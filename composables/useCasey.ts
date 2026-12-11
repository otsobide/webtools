/**
 * useCasey
 *
 * Composable powering the Casey tool: converts text between letter cases
 * (UPPER, lower, Title, Sentence, inverse, alternating) and identifier
 * styles (camelCase, PascalCase, snake_case, CONSTANT_CASE, kebab-case,
 * dot.case and URL slugs).
 *
 * There are two families of formats, on purpose:
 *
 * - Prose formats change letters in place and keep every space,
 *   punctuation mark and line break, so "It's 3 p.m., OK?" stays a
 *   sentence. Title Case capitalises each word and lowercases the rest,
 *   like most converters; acronyms are not preserved.
 * - Identifier formats split the text into words and join them again.
 *   The splitter treats anything that is not a letter, mark or digit as
 *   a separator, then breaks words at case changes: `fooBar` → foo|Bar,
 *   `XMLHttpRequest` → XML|Http|Request, `utf8Encode` → utf8|Encode.
 *   A lone plural "s" after an acronym stays attached (`userIDs` →
 *   user|IDs) because `I|Ds` is never what anyone means. Digits stay
 *   glued to the letters before them (`base64`, `sha256`). Apostrophes
 *   inside a word are dropped (`don't` → dont).
 *
 * Letters are matched with Unicode properties, so Cyrillic, Greek and
 * other cased scripts split and convert like Latin, and uncased scripts
 * (CJK, Thai, Devanagari…) pass through untouched instead of being
 * stripped. Slugs strip diacritics only from Latin and Greek letters and
 * fold a few letters NFD can't decompose (ß, æ, ø, ł…); there is no
 * transliteration, so a Cyrillic title gives a Cyrillic slug.
 *
 * Case mapping takes a BCP 47 locale because a few languages change the
 * rules: Turkish and Azerbaijani dotted/dotless i, Lithuanian dot
 * retention and Greek uppercase without accents. Two rules JS doesn't
 * implement are added by hand: Dutch capitalises "ij" as a pair (IJsland)
 * and a capitalised Greek word keeps its accent (Άλφα), since only
 * all-caps Greek drops it. The empty locale means plain Unicode rules.
 */

/** Every output format, in display order. */
export type CaseFormat =
  | 'upper'
  | 'lower'
  | 'title'
  | 'sentence'
  | 'camel'
  | 'pascal'
  | 'snake'
  | 'constant'
  | 'kebab'
  | 'dot'
  | 'slug'
  | 'inverse'
  | 'alternating'

export const CASE_FORMATS: CaseFormat[] = [
  'upper',
  'lower',
  'title',
  'sentence',
  'camel',
  'pascal',
  'snake',
  'constant',
  'kebab',
  'dot',
  'slug',
  'inverse',
  'alternating',
]

/** Locales whose case rules differ from plain Unicode; '' means plain Unicode. */
export const CASE_LOCALES = ['', 'tr', 'az', 'lt', 'el', 'nl'] as const

export interface CaseOptions {
  /** BCP 47 tag passed to `toLocaleUpperCase`/`toLocaleLowerCase`; '' for none. */
  locale: string
  /** Convert each line on its own instead of the whole text at once. */
  perLine: boolean
}

/** A word: letters, marks and digits, optionally joined by inner apostrophes. */
const WORD_RE = /[\p{L}\p{M}\p{N}]+(?:['’ʼ][\p{L}\p{M}\p{N}]+)*/gu
const APOSTROPHE_RE = /['’ʼ]/g
/** fooBar, utf8Encode, café́Bar (marks stay with their base letter). */
const LOWER_UPPER_RE = /([\p{Ll}\p{N}]\p{M}*)(?=\p{Lu})/gu
/** XMLHttp → XML|Http, but not IDs → I|Ds. */
const ACRONYM_RE = /(\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})(?!\p{Lu}s(?!\p{Ll}))/gu

/** Split text into words for the identifier formats. */
const splitWords = (text: string): string[] => {
  const words: string[] = []
  for (const [token] of text.matchAll(WORD_RE)) {
    const parts = token
      .replace(APOSTROPHE_RE, '')
      .replace(LOWER_UPPER_RE, '$1\0')
      .replace(ACRONYM_RE, '$1\0')
      .split('\0')
    for (const p of parts) if (p) words.push(p)
  }
  return words
}

const upper = (s: string, locale: string) => (locale ? s.toLocaleUpperCase(locale) : s.toUpperCase())
const lower = (s: string, locale: string) => (locale ? s.toLocaleLowerCase(locale) : s.toLowerCase())

/** Titlecase forms of the four Latin digraph letters; JS only knows upper/lower. */
const TITLECASE: Record<string, string> = {
  'Ǆ': 'ǅ', 'ǅ': 'ǅ', 'ǆ': 'ǅ',
  'Ǉ': 'ǈ', 'ǈ': 'ǈ', 'ǉ': 'ǈ',
  'Ǌ': 'ǋ', 'ǋ': 'ǋ', 'ǌ': 'ǋ',
  'Ǳ': 'ǲ', 'ǲ': 'ǲ', 'ǳ': 'ǲ',
}

/** Uppercase the first letter of an already-lowercased word, as titlecase. */
const capitalizeLowered = (w: string, locale: string): string => {
  if (locale === 'nl' && w.startsWith('ij')) return 'IJ' + w.slice(2)
  const first = String.fromCodePoint(w.codePointAt(0)!)
  const rest = w.slice(first.length)
  const head = TITLECASE[first] ?? (locale === 'el' ? first.toUpperCase() : upper(first, locale))
  return head + rest
}

const capitalize = (w: string, locale: string) => capitalizeLowered(lower(w, locale), locale)

const titleCase = (text: string, locale: string): string =>
  text.replace(WORD_RE, (w) => capitalize(w, locale))

/**
 * Sentence starts: the beginning of the text, after . ! ? … ‽ (plus any
 * closing quotes or brackets) and whitespace, or after CJK full stops,
 * which take no space. The first letter after that is capitalised,
 * skipping opening punctuation like ¿ ¡ or quotes; a digit there ends
 * the search so "3 apples" doesn't become "3 Apples".
 */
const SENTENCE_RE = /(^|[.!?…‽][\p{Pe}\p{Pf}"'»]*\s+|[。！？]\s*)([^\p{L}\p{N}]*)(ij|\p{L}\p{M}*)/gu

const sentenceCase = (text: string, locale: string): string =>
  lower(text, locale).replace(SENTENCE_RE, (_m, start: string, skip: string, letter: string) =>
    start + skip + capitalizeLowered(letter, locale),
  )

const inverse = (text: string, locale: string): string => {
  let out = ''
  for (const ch of text) {
    const up = upper(ch, locale)
    out += up === ch ? lower(ch, locale) : up
  }
  return out
}

const alternating = (text: string, locale: string): string => {
  let out = ''
  let i = 0
  for (const ch of text) {
    if (/\p{L}/u.test(ch)) {
      out += i % 2 === 0 ? lower(ch, locale) : upper(ch, locale)
      i++
    } else {
      out += ch
    }
  }
  return out
}

/** Letters NFD can't decompose into a base letter plus marks. */
const SLUG_FOLD: Record<string, string> = {
  'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd', 'ð': 'd',
  'ł': 'l', 'ŀ': 'l', 'þ': 'th', 'ı': 'i', 'ħ': 'h', 'ŧ': 't',
}
const SLUG_FOLD_RE = new RegExp(`[${Object.keys(SLUG_FOLD).join('')}]`, 'g')
/** Marks after a Latin or Greek base, once decomposed (é → e, ά → α). */
const LATIN_GREEK_MARKS_RE = /([\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu

const slugWord = (w: string, locale: string): string =>
  lower(w, locale)
    .normalize('NFD')
    .replace(LATIN_GREEK_MARKS_RE, '$1')
    .normalize('NFC')
    .replace(SLUG_FOLD_RE, (c) => SLUG_FOLD[c])

const convertOne = (text: string, format: CaseFormat, locale: string): string => {
  switch (format) {
    case 'upper':
      return upper(text, locale)
    case 'lower':
      return lower(text, locale)
    case 'title':
      return titleCase(text, locale)
    case 'sentence':
      return sentenceCase(text, locale)
    case 'inverse':
      return inverse(text, locale)
    case 'alternating':
      return alternating(text, locale)
  }
  const words = splitWords(text)
  switch (format) {
    case 'camel':
      return words.map((w, i) => (i === 0 ? lower(w, locale) : capitalize(w, locale))).join('')
    case 'pascal':
      return words.map((w) => capitalize(w, locale)).join('')
    case 'snake':
      return words.map((w) => lower(w, locale)).join('_')
    case 'constant':
      return words.map((w) => upper(w, locale)).join('_')
    case 'kebab':
      return words.map((w) => lower(w, locale)).join('-')
    case 'dot':
      return words.map((w) => lower(w, locale)).join('.')
    case 'slug':
      return words.map((w) => slugWord(w, locale)).filter(Boolean).join('-')
  }
}

/** Convert `text` to one format, either as a whole or line by line. */
const convertCase = (text: string, format: CaseFormat, opts: CaseOptions): string => {
  if (!opts.perLine) return convertOne(text, format, opts.locale)
  return text
    .split(/\r?\n/)
    .map((line) => convertOne(line, format, opts.locale))
    .join('\n')
}

export const useCasey = () => ({ splitWords, convertCase })
