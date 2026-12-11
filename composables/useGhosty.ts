/**
 * useGhosty
 *
 * Composable powering the Ghosty tool: finds characters that are
 * invisible or pretend to be something else, and cleans them out.
 *
 * Categories, checked in this order for each code point:
 * - tag: Unicode tag characters (U+E0000–U+E007F). They mirror ASCII
 *   invisibly and are used to smuggle instructions into LLM prompts, so
 *   each run is decoded back to ASCII.
 * - variation: variation selectors. A run of them after one character can
 *   carry arbitrary bytes (VS1–VS16 = 0–15, VS17–VS256 = 16–255), so runs
 *   are decoded as UTF-8 too.
 * - bidi: direction overrides, embeddings, isolates and marks ("Trojan
 *   Source": code or filenames that display in a different order than
 *   they are read).
 * - softHyphen, filler (Hangul and Khmer letters that render blank, used
 *   for empty-looking usernames), zeroWidth (every other
 *   Default_Ignorable code point, ZWSP, BOM, word joiner…), control (C0 and
 *   C1 except tab, LF and CR) and space (every White_Space character that
 *   is not an ASCII space, plus the blank braille cell).
 * - homoglyph: letters that look Latin but aren't, judged per word. A
 *   Cyrillic, Greek or Armenian lookalike is flagged when every non-Latin
 *   letter in its word has a Latin twin and the word either contains real
 *   Latin letters ("pаypal") or the text is mostly Latin ("Ѕсоре" in an
 *   English sentence). That keeps Russian or Greek prose, where "а" and
 *   "о" are ordinary words, out of the report. Mathematical styled
 *   letters (𝐛𝐨𝐥𝐝) are always flagged; full-width and letterlike ones only
 *   next to real Latin letters, because "ＰＣ" is normal in Japanese.
 *   The confusables table is a short hand-picked list, not Unicode's
 *   confusables.txt.
 *
 * Invisible characters that a legitimate text needs are left alone:
 * ZWJ inside emoji sequences, a single VS15/VS16 after an emoji, a single
 * ideographic or Mongolian variation selector after its base, ZWJ/ZWNJ
 * between letters of scripts that use them for shaping (Arabic,
 * Devanagari…), and the tag sequences of the England, Scotland and
 * Wales flags. Cleaning only touches what was reported.
 *
 * Text is walked by code point, never by UTF-16 unit, so astral
 * characters (tags, emoji, math letters) are never split. Findings keep
 * their UTF-16 offset so the component can slice the original string.
 */

export type GhostKind =
  | 'tag'
  | 'bidi'
  | 'variation'
  | 'zeroWidth'
  | 'filler'
  | 'control'
  | 'softHyphen'
  | 'space'
  | 'homoglyph'

/** Display order, most dangerous first. */
const GHOST_KINDS: GhostKind[] = [
  'tag',
  'bidi',
  'variation',
  'zeroWidth',
  'filler',
  'control',
  'softHyphen',
  'space',
  'homoglyph',
]

export interface GhostFinding {
  kind: GhostKind
  cp: number
  /** UTF-16 offset in the analysed text. */
  index: number
  /** UTF-16 length: 1, or 2 for astral code points. */
  length: number
  /** For homoglyphs, the Latin character it imitates. */
  latin?: string
}

export interface HiddenMessage {
  kind: 'tag' | 'variation'
  index: number
  text: string
}

export type GhostSegment =
  | { type: 'text'; text: string }
  | {
      type: 'mark'
      kind: GhostKind
      /** The original characters covered by this mark. */
      text: string
      findings: GhostFinding[]
      /** Decoded payload when the run is a tag or variation-selector message. */
      hidden?: string
    }

export interface GhostSummaryCode {
  cp: number
  count: number
  latin?: string
}

export interface GhostSummaryRow {
  kind: GhostKind
  total: number
  codes: GhostSummaryCode[]
}

export interface GhostyAnalysis {
  findings: GhostFinding[]
  segments: GhostSegment[]
  hidden: HiddenMessage[]
  summary: GhostSummaryRow[]
  /** False when the text changes under NFC (e.g. accents stored as combining marks). */
  isNfc: boolean
}

export type GhostNormalization = 'none' | 'NFC' | 'NFKC'

export interface GhostCleanOptions {
  /** Drop tags, bidi, variation selectors, zero-width, fillers, controls and soft hyphens. */
  removeInvisible: boolean
  /** Turn unusual spaces into U+0020 and line/paragraph separators into LF. */
  normalizeSpaces: boolean
  /** Replace lookalike letters with the Latin letter they imitate. */
  replaceHomoglyphs: boolean
  normalization: GhostNormalization
}

/** Lookalike → Latin, as pairs: Cyrillic, then Greek, then Armenian. */
const CONFUSABLE_PAIRS =
  'АAВBЕEКKМMНHОOРPСCТTХXУYЅSІIЈJԚQԜWҮYӀIѴV' +
  'аaеeоoрpсcуyхxѕsіiјjһhԛqԝwӏlԁdгrүyѵv' +
  'ΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧXϹCͿJϜF' +
  'οoνvιiαaυuρpϲcϳjγy' +
  'ՏSՍUՕOԼLօoսuոnհhցgզq'

const CONFUSABLES = new Map<number, string>()
for (let i = 0; i < CONFUSABLE_PAIRS.length; i += 2) {
  CONFUSABLES.set(CONFUSABLE_PAIRS.codePointAt(i)!, CONFUSABLE_PAIRS[i + 1])
}

/** Letters that render as blank space. */
const FILLERS = new Set([0x115f, 0x1160, 0x3164, 0xffa0, 0x17b4, 0x17b5])

/** One regex to rule out ordinary characters fast. */
const SUSPECT_RE =
  /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{White_Space}\p{Bidi_Control}\p{Variation_Selector}⠀￹-￻]/u
const VS_RE = /\p{Variation_Selector}/u
const BIDI_RE = /\p{Bidi_Control}/u
const CONTROL_RE = /\p{Cc}/u
const EMOJI_RE = /\p{Emoji}/u
const PICTO_RE = /\p{Extended_Pictographic}/u
const MODIFIER_RE = /\p{Emoji_Modifier}/u
const IDEOGRAPH_RE = /\p{Ideographic}/u
const MONGOLIAN_RE = /\p{Script=Mongolian}/u
/** Scripts where ZWJ/ZWNJ legitimately control letter joining or conjuncts. */
const JOINING_RE =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Myanmar}\p{Script=Khmer}\p{Script=Tibetan}]/u

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu
const LATIN_LETTER_RE = /\p{Script=Latin}/u
const LOOKALIKE_SCRIPT_RE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u
const LETTER_RE = /\p{L}/u
const ASCII_ALNUM_RE = /^[A-Za-z0-9]$/

const chr = (cp: number) => String.fromCodePoint(cp)
const isVs = (cp: number | undefined) => cp !== undefined && VS_RE.test(chr(cp))
const isTagLetter = (cp: number) =>
  (cp >= 0xe0030 && cp <= 0xe0039) || (cp >= 0xe0061 && cp <= 0xe007a)

/** UTF-16 length of the 🏴 subdivision flag tag sequence starting at `i`, or 0. */
const flagSequenceLength = (text: string, i: number): number => {
  let j = i + 2
  let letters = 0
  while (j < text.length) {
    const cp = text.codePointAt(j)!
    if (cp === 0xe007f) return letters > 0 ? j + 2 - i : 0
    if (!isTagLetter(cp) || ++letters > 32) return 0
    j += 2
  }
  return 0
}

const kindOf = (cp: number): GhostKind | null => {
  if (cp >= 0xe0000 && cp <= 0xe007f) return 'tag'
  if (FILLERS.has(cp)) return 'filler'
  if (cp === 0x2800) return 'space'
  const ch = chr(cp)
  if (!SUSPECT_RE.test(ch)) return null
  if (VS_RE.test(ch)) return 'variation'
  if (BIDI_RE.test(ch)) return 'bidi'
  if (cp === 0xad) return 'softHyphen'
  if (CONTROL_RE.test(ch)) return cp === 0x09 || cp === 0x0a || cp === 0x0d ? null : 'control'
  if (/\p{White_Space}/u.test(ch)) return 'space'
  return 'zeroWidth'
}

/** Is this otherwise reportable character part of legitimate text? */
const isLegit = (cp: number, prev: number | undefined, next: number | undefined): boolean => {
  if (cp === 0x200d || cp === 0x200c) {
    if (prev === undefined || next === undefined) return false
    const p = chr(prev)
    const n = chr(next)
    if (cp === 0x200d && (PICTO_RE.test(p) || MODIFIER_RE.test(p) || prev === 0xfe0f) && PICTO_RE.test(n)) {
      return true
    }
    return JOINING_RE.test(p) && JOINING_RE.test(n)
  }
  if (VS_RE.test(chr(cp))) {
    if (prev === undefined || isVs(prev) || isVs(next)) return false
    const base = chr(prev)
    if (cp === 0xfe0e || cp === 0xfe0f) {
      if (EMOJI_RE.test(base)) return true
    }
    if (cp >= 0x180b && cp <= 0x180f) return MONGOLIAN_RE.test(base)
    return IDEOGRAPH_RE.test(base)
  }
  return false
}

/** Latin character a lookalike imitates, and whether it is a math styled letter. */
const lookalikeOf = (cp: number): { latin: string; styled: 'script' | 'math' | 'compat' } | null => {
  const latin = CONFUSABLES.get(cp)
  if (latin) return { latin, styled: 'script' }
  const isMath = cp >= 0x1d400 && cp <= 0x1d7ff
  const isCompat = (cp >= 0xff10 && cp <= 0xff5a) || (cp >= 0x2100 && cp <= 0x214f)
  if (!isMath && !isCompat) return null
  const folded = chr(cp).normalize('NFKC')
  if (!ASCII_ALNUM_RE.test(folded)) return null
  return { latin: folded, styled: isMath ? 'math' : 'compat' }
}

const findInvisible = (text: string): GhostFinding[] => {
  const findings: GhostFinding[] = []
  let prev: number | undefined
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!
    const len = cp > 0xffff ? 2 : 1
    if (cp === 0x1f3f4) {
      const flag = flagSequenceLength(text, i)
      if (flag > 0) {
        prev = 0xe007f
        i += flag
        continue
      }
    }
    // Printable ASCII is by far the common case.
    if (cp >= 0x20 && cp < 0x7f) {
      prev = cp
      i += len
      continue
    }
    const kind = kindOf(cp)
    if (kind) {
      const next = text.codePointAt(i + len)
      if (!isLegit(cp, prev, next)) findings.push({ kind, cp, index: i, length: len })
    }
    prev = cp
    i += len
  }
  return findings
}

const findHomoglyphs = (text: string): GhostFinding[] => {
  interface Candidate {
    finding: GhostFinding
    styled: 'script' | 'math' | 'compat'
  }
  interface Word {
    candidates: Candidate[]
    realLatin: boolean
    foreign: boolean
  }
  const words: Word[] = []
  let latinLetters = 0
  let lookalikeScriptLetters = 0

  for (const m of text.matchAll(WORD_RE)) {
    const word: Word = { candidates: [], realLatin: false, foreign: false }
    let offset = m.index!
    for (const ch of m[0]) {
      const cp = ch.codePointAt(0)!
      const look = lookalikeOf(cp)
      if (look) {
        if (look.styled === 'script') lookalikeScriptLetters++
        word.candidates.push({
          finding: { kind: 'homoglyph', cp, index: offset, length: ch.length, latin: look.latin },
          styled: look.styled,
        })
      } else if (LETTER_RE.test(ch)) {
        if (LATIN_LETTER_RE.test(ch)) {
          word.realLatin = true
          latinLetters++
        } else {
          word.foreign = true
          if (LOOKALIKE_SCRIPT_RE.test(ch)) lookalikeScriptLetters++
        }
      }
      offset += ch.length
    }
    if (word.candidates.length > 0) words.push(word)
  }

  const mostlyLatin = latinLetters > lookalikeScriptLetters
  const findings: GhostFinding[] = []
  for (const w of words) {
    for (const c of w.candidates) {
      const flagged =
        c.styled === 'math' ||
        (c.styled === 'compat' && w.realLatin) ||
        (c.styled === 'script' && !w.foreign && (w.realLatin || mostlyLatin))
      if (flagged) findings.push(c.finding)
    }
  }
  return findings
}

const decodeTags = (run: GhostFinding[]): string =>
  run
    .filter((f) => f.cp >= 0xe0020 && f.cp <= 0xe007e)
    .map((f) => String.fromCharCode(f.cp - 0xe0000))
    .join('')

/** Bytes hidden in a run of VS1–VS256; null if the run isn't valid printable UTF-8. */
const decodeVariationSelectors = (run: GhostFinding[]): string | null => {
  if (run.length < 2) return null
  const bytes = new Uint8Array(run.length)
  for (let i = 0; i < run.length; i++) {
    const cp = run[i].cp
    if (cp >= 0xfe00 && cp <= 0xfe0f) bytes[i] = cp - 0xfe00
    else if (cp >= 0xe0100 && cp <= 0xe01ef) bytes[i] = cp - 0xe0100 + 16
    else return null
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) || text.trim() === '') return null
    return text
  } catch {
    return null
  }
}

/** Group findings into runs of adjacent characters of the same kind. */
const groupRuns = (findings: GhostFinding[]): GhostFinding[][] => {
  const runs: GhostFinding[][] = []
  for (const f of findings) {
    const run = runs[runs.length - 1]
    const last = run?.[run.length - 1]
    if (last && last.kind === f.kind && last.index + last.length === f.index) run.push(f)
    else runs.push([f])
  }
  return runs
}

/** Find every reportable character in `text`, with a marked-up rendering and a summary. */
const analyze = (text: string): GhostyAnalysis => {
  const findings = [...findInvisible(text), ...findHomoglyphs(text)].sort((a, b) => a.index - b.index)

  const segments: GhostSegment[] = []
  const hidden: HiddenMessage[] = []
  let cursor = 0
  for (const run of groupRuns(findings)) {
    const start = run[0].index
    const last = run[run.length - 1]
    const end = last.index + last.length
    if (start > cursor) segments.push({ type: 'text', text: text.slice(cursor, start) })
    const kind = run[0].kind
    let payload: string | null = null
    if (kind === 'tag') payload = decodeTags(run) || null
    else if (kind === 'variation') payload = decodeVariationSelectors(run)
    if (payload !== null) hidden.push({ kind: kind as 'tag' | 'variation', index: start, text: payload })
    segments.push({
      type: 'mark',
      kind,
      text: text.slice(start, end),
      findings: run,
      ...(payload !== null ? { hidden: payload } : {}),
    })
    cursor = end
  }
  if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) })

  const byKind = new Map<GhostKind, Map<number, GhostSummaryCode>>()
  for (const f of findings) {
    let codes = byKind.get(f.kind)
    if (!codes) byKind.set(f.kind, (codes = new Map()))
    const entry = codes.get(f.cp)
    if (entry) entry.count++
    else codes.set(f.cp, { cp: f.cp, count: 1, ...(f.latin ? { latin: f.latin } : {}) })
  }
  const summary: GhostSummaryRow[] = GHOST_KINDS.filter((k) => byKind.has(k)).map((kind) => {
    const codes = [...byKind.get(kind)!.values()].sort((a, b) => b.count - a.count || a.cp - b.cp)
    return { kind, total: codes.reduce((n, c) => n + c.count, 0), codes }
  })

  return { findings, segments, hidden, summary, isNfc: text === text.normalize('NFC') }
}

/** Apply the chosen fixes to the reported findings, then normalise. */
const clean = (text: string, findings: GhostFinding[], opts: GhostCleanOptions): string => {
  let out = ''
  let cursor = 0
  for (const f of findings) {
    out += text.slice(cursor, f.index)
    const original = text.slice(f.index, f.index + f.length)
    if (f.kind === 'homoglyph') {
      out += opts.replaceHomoglyphs ? f.latin! : original
    } else if (f.kind === 'space') {
      const separator = f.cp === 0x2028 || f.cp === 0x2029
      out += opts.normalizeSpaces ? (separator ? '\n' : ' ') : original
    } else if (opts.removeInvisible) {
      // NEL is a line break in some legacy encodings; dropping it would join lines.
      out += f.cp === 0x85 ? '\n' : ''
    } else {
      out += original
    }
    cursor = f.index + f.length
  }
  out += text.slice(cursor)
  return opts.normalization === 'none' ? out : out.normalize(opts.normalization)
}

const C0_NAMES = [
  'NUL', 'SOH', 'STX', 'ETX', 'EOT', 'ENQ', 'ACK', 'BEL', 'BS', 'HT', 'LF', 'VT', 'FF', 'CR', 'SO', 'SI',
  'DLE', 'DC1', 'DC2', 'DC3', 'DC4', 'NAK', 'SYN', 'ETB', 'CAN', 'EM', 'SUB', 'ESC', 'FS', 'GS', 'RS', 'US',
]

/** Standard abbreviations (as in Unicode charts) for the characters Ghosty reports. */
const NAMES: Record<number, string> = {
  0x7f: 'DEL', 0x85: 'NEL', 0xa0: 'NBSP', 0xad: 'SHY', 0x34f: 'CGJ', 0x61c: 'ALM',
  0x115f: 'HCF', 0x1160: 'HJF', 0x1680: 'OGSP', 0x17b4: 'KIVAQ', 0x17b5: 'KIVAA', 0x180e: 'MVS',
  0x2000: 'NQSP', 0x2001: 'MQSP', 0x2002: 'ENSP', 0x2003: 'EMSP', 0x2004: '3/MSP', 0x2005: '4/MSP',
  0x2006: '6/MSP', 0x2007: 'FSP', 0x2008: 'PSP', 0x2009: 'THSP', 0x200a: 'HSP',
  0x200b: 'ZWSP', 0x200c: 'ZWNJ', 0x200d: 'ZWJ', 0x200e: 'LRM', 0x200f: 'RLM',
  0x2028: 'LSEP', 0x2029: 'PSEP', 0x202a: 'LRE', 0x202b: 'RLE', 0x202c: 'PDF', 0x202d: 'LRO',
  0x202e: 'RLO', 0x202f: 'NNBSP', 0x205f: 'MMSP', 0x2060: 'WJ', 0x2061: 'FA', 0x2062: 'IT',
  0x2063: 'IS', 0x2064: 'IP', 0x2066: 'LRI', 0x2067: 'RLI', 0x2068: 'FSI', 0x2069: 'PDI',
  0x2800: 'BRAILLE BLANK', 0x3000: 'IDSP', 0x3164: 'HF', 0xfeff: 'BOM', 0xffa0: 'HWHF',
  0xe0001: 'LANG TAG', 0xe007f: 'CANCEL TAG',
}

/** `U+200B`-style code point label. */
const formatCodePoint = (cp: number): string =>
  'U+' + cp.toString(16).toUpperCase().padStart(4, '0')

/** Short name of a reportable character (ZWSP, RLO, VS16, TAG a…), or '' if none. */
const codeName = (cp: number): string => {
  if (cp < 0x20) return C0_NAMES[cp]
  if (NAMES[cp]) return NAMES[cp]
  if (cp >= 0xfe00 && cp <= 0xfe0f) return `VS${cp - 0xfe00 + 1}`
  if (cp >= 0xe0100 && cp <= 0xe01ef) return `VS${cp - 0xe0100 + 17}`
  if (cp >= 0x180b && cp <= 0x180d) return `FVS${cp - 0x180b + 1}`
  if (cp === 0x180f) return 'FVS4'
  if (cp === 0xe0020) return 'TAG SP'
  if (cp > 0xe0020 && cp < 0xe007f) return `TAG ${String.fromCharCode(cp - 0xe0000)}`
  return ''
}

export const useGhosty = () => ({ analyze, clean, codeName, formatCodePoint })
