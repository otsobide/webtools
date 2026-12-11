/**
 * useBarcody
 *
 * Composable powering the Barcody tool: encodes 1D barcodes natively
 * (EAN-13, EAN-8, UPC-A, Code 128 and Code 39) and renders them as SVG,
 * plus a PNG export that rasterises that same SVG on a canvas.
 *
 * Encoding produces a module string ('1' bar, '0' space) and the
 * human-readable text positioned in module units, so the renderer only
 * multiplies by the module width: every edge lands on a whole pixel and
 * the bars stay crisp in both SVG and PNG.
 *
 * EAN/UPC: the check digit is computed when it's left out and verified
 * when it's given. Spaces and hyphens are ignored, so "0 36000 29145 2"
 * works as printed. The text follows the standard layout: EAN-13's first
 * digit sits in the left quiet zone, UPC-A's first and last digits are
 * smaller and outside the bars (whose own bars extend like the guards).
 *
 * Code 128: code sets are chosen with the rules of ISO/IEC 15417
 * Annex E: start in C when the data opens with 4+ digits (or is exactly
 * 2), switch to C for runs of 4+ digits (an odd run keeps its first digit
 * in A/B), and use A only for ASCII control characters, with a one-off
 * SHIFT when A and B characters alternate. Control characters can be
 * typed as escapes (`\n`, `\t`, `\xHH`…) when the option is on. No
 * FNC1/GS1-128 and no FNC4 for bytes above 127.
 *
 * Code 39: wide elements are 3 modules (the ratio may be 2:1 to 3:1;
 * only 2 or 3 keep integer modules, and 3 is the more forgiving).
 * Lowercase is folded to uppercase, since the symbology has no lowercase.
 * The optional mod-43 check character is drawn but not printed below,
 * the way scanners usually strip it.
 *
 * The text uses the system monospace font (OCR-B isn't bundled); its
 * width is estimated at 0.6 em to widen the margins when a label would
 * overflow the bars.
 */

export type BarcodySymbology = 'ean13' | 'ean8' | 'upca' | 'code128' | 'code39'

export const BARCODY_SYMBOLOGIES: BarcodySymbology[] = ['ean13', 'ean8', 'upca', 'code128', 'code39']

export const BARCODY_EXAMPLES: Record<BarcodySymbology, string> = {
  ean13: '4006381333931',
  ean8: '96385074',
  upca: '036000291452',
  code128: 'Cervantic-2026-000123',
  code39: 'CERVANTIC-39',
}

/** Minimum quiet zone in modules recommended by each specification. */
export const BARCODY_MIN_QUIET: Record<BarcodySymbology, number> = {
  ean13: 11,
  ean8: 7,
  upca: 9,
  code128: 10,
  code39: 10,
}

export type BarcodyErrorCode =
  | 'digitsOnly'
  | 'length'
  | 'checkDigit'
  | 'nonAscii'
  | 'badEscape'
  | 'code39Char'

export interface BarcodyError {
  code: BarcodyErrorCode
  params?: Record<string, string | number>
}

export interface BarcodyTextItem {
  /** Horizontal center, in modules from the first module of the symbol. */
  x: number
  text: string
  /** UPC-A prints its outer digits smaller. */
  small?: boolean
}

export interface BarcodyEncoding {
  symbology: BarcodySymbology
  /** One character per module: '1' is a bar, '0' a space. */
  modules: string
  /** Module ranges [start, end) whose bars reach down into the text (EAN/UPC guards). */
  guards: [number, number][]
  text: BarcodyTextItem[]
  /** Encoded data as the scanner reads it (EAN/UPC include the check digit). */
  data: string
  /** EAN/UPC check digit or Code 39 check character. */
  check?: { value: string; computed: boolean }
  /** Code 128 only: the checksum value and the code sets used, in order. */
  checksum?: number
  codeSets?: string[]
}

export type BarcodyResult = { ok: true; encoding: BarcodyEncoding } | { ok: false; error: BarcodyError }

export interface BarcodyEncodeOptions {
  /** Code 39: append the mod-43 check character. */
  code39Check: boolean
  /** Code 128: decode `\n`, `\r`, `\t`, `\\` and `\xHH` escapes. */
  code128Escapes: boolean
}

export interface BarcodyRenderOptions {
  /** Pixels per module, rounded and clamped to 1..10. */
  moduleWidth: number
  /** Bar height in pixels, clamped to 10..600. */
  barHeight: number
  /** Quiet zone on each side, in modules, clamped to 0..50. */
  quietZone: number
  showText: boolean
  fgColor: string
  bgColor: string
}

export interface BarcodySvg {
  svg: string
  width: number
  height: number
}

// EAN/UPC digit patterns. R is L inverted, G is R reversed.
const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const EAN_R = EAN_L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''))
const EAN_G = EAN_R.map((p) => [...p].reverse().join(''))
/** EAN-13 encodes its first digit in the L/G parity of the next six. */
const EAN13_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

/** Code 128 bar/space widths for values 0..105 (103-105 are the start codes), then the stop. */
const C128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]
const C128_SHIFT = 98
const C128_CODE_C = 99
const C128_START: Record<'A' | 'B' | 'C', number> = { A: 103, B: 104, C: 105 }
const C128_STOP = 106
/** Value of the "switch to set X" symbol, keyed by the current set and then the target. */
const C128_SWITCH: Record<'A' | 'B' | 'C', Partial<Record<'A' | 'B' | 'C', number>>> = {
  A: { B: 100, C: 99 },
  B: { A: 101, C: 99 },
  C: { A: 101, B: 100 },
}

/** Code 39: 9 elements (bar first), 1 = wide. Order gives the mod-43 value. */
const C39_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%'
const C39_PATTERNS = [
  '000110100', '100100001', '001100001', '101100000', '000110001', '100110000', '001110000', '000100101',
  '100100100', '001100100', '100001001', '001001001', '101001000', '000011001', '100011000', '001011000',
  '000001101', '100001100', '001001100', '000011100', '100000011', '001000011', '101000010', '000010011',
  '100010010', '001010010', '000000111', '100000110', '001000110', '000010110', '110000001', '011000001',
  '111000000', '010010001', '110010000', '011010000', '010000101', '110000100', '011000100', '010101000',
  '010100010', '010001010', '000101010',
]
const C39_STAR = '010010100'
const C39_WIDE = 3

const FONT_FAMILY = "ui-monospace, Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace"
/** Font size in modules; at 0.6 em per digit this fits the 7-module EAN digits. */
const FONT_MODULES = 9
const SMALL_FONT_RATIO = 0.75
/** EAN/UPC guards reach this many modules below the other bars. */
const GUARD_EXTRA_MODULES = 5
const MONO_ADVANCE = 0.6

const clampInt = (n: number, min: number, max: number) =>
  Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min
const round2 = (n: number) => Math.round(n * 100) / 100

/** Weights 3, 1, 3… from the rightmost digit, as EAN-8, EAN-13 and UPC-A share. */
const eanCheckDigit = (digits: string): number => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    const weight = (digits.length - i) % 2 === 1 ? 3 : 1
    sum += Number(digits[i]) * weight
  }
  return (10 - (sum % 10)) % 10
}

/** Strip separators, check the length and verify or append the check digit. */
const eanDigits = (
  input: string,
  length: number,
): { ok: true; digits: string; computed: boolean } | { ok: false; error: BarcodyError } => {
  const digits = input.replace(/[\s-]/g, '')
  if (!/^\d*$/.test(digits)) return { ok: false, error: { code: 'digitsOnly' } }
  if (digits.length !== length - 1 && digits.length !== length) {
    return { ok: false, error: { code: 'length', params: { short: length - 1, full: length, count: digits.length } } }
  }
  const expected = String(eanCheckDigit(digits.slice(0, length - 1)))
  if (digits.length === length - 1) return { ok: true, digits: digits + expected, computed: true }
  if (digits[length - 1] !== expected) {
    return { ok: false, error: { code: 'checkDigit', params: { expected, given: digits[length - 1] } } }
  }
  return { ok: true, digits, computed: false }
}

const digitCenters = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => start + 7 * i + 3.5)

const encodeEan13 = (digits: string): BarcodyEncoding => {
  const parity = EAN13_PARITY[Number(digits[0])]
  let modules = '101'
  for (let i = 1; i <= 6; i++) {
    const d = Number(digits[i])
    modules += parity[i - 1] === 'L' ? EAN_L[d] : EAN_G[d]
  }
  modules += '01010'
  for (let i = 7; i <= 12; i++) modules += EAN_R[Number(digits[i])]
  modules += '101'
  const text: BarcodyTextItem[] = [
    { x: -4, text: digits[0] },
    ...digitCenters(3, 6).map((x, i) => ({ x, text: digits[i + 1] })),
    ...digitCenters(50, 6).map((x, i) => ({ x, text: digits[i + 7] })),
  ]
  return {
    symbology: 'ean13',
    modules,
    guards: [[0, 3], [45, 50], [92, 95]],
    text,
    data: digits,
  }
}

const encodeEan8 = (digits: string): BarcodyEncoding => {
  let modules = '101'
  for (let i = 0; i < 4; i++) modules += EAN_L[Number(digits[i])]
  modules += '01010'
  for (let i = 4; i < 8; i++) modules += EAN_R[Number(digits[i])]
  modules += '101'
  const text: BarcodyTextItem[] = [
    ...digitCenters(3, 4).map((x, i) => ({ x, text: digits[i] })),
    ...digitCenters(36, 4).map((x, i) => ({ x, text: digits[i + 4] })),
  ]
  return { symbology: 'ean8', modules, guards: [[0, 3], [31, 36], [64, 67]], text, data: digits }
}

const encodeUpcA = (digits: string): BarcodyEncoding => {
  let modules = '101'
  for (let i = 0; i < 6; i++) modules += EAN_L[Number(digits[i])]
  modules += '01010'
  for (let i = 6; i < 12; i++) modules += EAN_R[Number(digits[i])]
  modules += '101'
  const text: BarcodyTextItem[] = [
    { x: -4, text: digits[0], small: true },
    ...digitCenters(10, 5).map((x, i) => ({ x, text: digits[i + 1] })),
    ...digitCenters(50, 5).map((x, i) => ({ x, text: digits[i + 6] })),
    { x: 99, text: digits[11], small: true },
  ]
  // The number system and check digits get guard-length bars too.
  return {
    symbology: 'upca',
    modules,
    guards: [[0, 10], [45, 50], [85, 95]],
    text,
    data: digits,
  }
}

/** Decode `\n`, `\r`, `\t`, `\\` and `\xHH`; any other backslash sequence is an error. */
const decodeEscapes = (input: string): { ok: true; value: string } | { ok: false; error: BarcodyError } => {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = input[i + 1]
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === '\\') out += '\\'
    else if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(input.slice(i + 2, i + 4))) {
      out += String.fromCharCode(parseInt(input.slice(i + 2, i + 4), 16))
      i += 2
    } else {
      return { ok: false, error: { code: 'badEscape', params: { seq: input.slice(i, i + 4) } } }
    }
    i++
  }
  return { ok: true, value: out }
}

/** Control characters drawn as their Unicode "control picture" so the label stays readable and valid XML. */
const printable = (s: string) =>
  s.replace(/[\x00-\x1f\x7f]/g, (c) => String.fromCharCode(c === '\x7f' ? 0x2421 : 0x2400 + c.charCodeAt(0)))

const isDigitCode = (c: number) => c >= 48 && c <= 57
const isControlCode = (c: number) => c < 32
/** Characters only set B has: backtick, lowercase, braces, pipe, tilde and DEL. */
const isLowerCode = (c: number) => c >= 96

const encodeCode128 = (raw: string, escapes: boolean): BarcodyResult => {
  let value = raw
  if (escapes) {
    const decoded = decodeEscapes(raw)
    if (!decoded.ok) return decoded
    value = decoded.value
  }
  for (const ch of value) {
    if (ch.codePointAt(0)! > 127) return { ok: false, error: { code: 'nonAscii', params: { char: ch } } }
  }
  const codes = [...value].map((c) => c.charCodeAt(0))
  const n = codes.length

  const digitRun = (from: number) => {
    let i = from
    while (i < n && isDigitCode(codes[i])) i++
    return i - from
  }
  /** Annex E 1b/1c: A if a control character comes before any lowercase, else B. */
  const aOrB = (from: number): 'A' | 'B' => {
    for (let i = from; i < n; i++) {
      if (isControlCode(codes[i])) return 'A'
      if (isLowerCode(codes[i])) return 'B'
    }
    return 'B'
  }
  /** True if `wanted` shows up after `from` before another character of type `other`. */
  const comesFirst = (from: number, wanted: (c: number) => boolean, other: (c: number) => boolean) => {
    for (let i = from; i < n; i++) {
      if (wanted(codes[i])) return true
      if (other(codes[i])) return false
    }
    return false
  }
  const valueIn = (set: 'A' | 'B', c: number) => (set === 'A' && c < 32 ? c + 64 : c - 32)

  const startRun = digitRun(0)
  let set: 'A' | 'B' | 'C' = (startRun === 2 && n === 2) || startRun >= 4 ? 'C' : aOrB(0)
  const symbols = [C128_START[set]]
  const codeSets: string[] = [set]
  const switchTo = (target: 'A' | 'B' | 'C') => {
    symbols.push(C128_SWITCH[set][target]!)
    set = target
    codeSets.push(target)
  }

  let i = 0
  while (i < n) {
    if (set === 'C') {
      if (digitRun(i) >= 2) {
        symbols.push(Number(value.slice(i, i + 2)))
        i += 2
      } else {
        switchTo(aOrB(i))
      }
      continue
    }
    const run = digitRun(i)
    if (run >= 4) {
      // An odd run keeps its first digit in the current set so C gets pairs.
      if (run % 2 === 1) symbols.push(valueIn(set, codes[i++]))
      switchTo('C')
      continue
    }
    const c = codes[i]
    if (set === 'B' && isControlCode(c)) {
      if (comesFirst(i + 1, isLowerCode, isControlCode)) {
        symbols.push(C128_SHIFT, valueIn('A', c))
        i++
        continue
      }
      switchTo('A')
    } else if (set === 'A' && isLowerCode(c)) {
      if (comesFirst(i + 1, isControlCode, isLowerCode)) {
        symbols.push(C128_SHIFT, valueIn('B', c))
        i++
        continue
      }
      switchTo('B')
    }
    symbols.push(valueIn(set, c))
    i++
  }

  const checksum = symbols.reduce((sum, v, k) => sum + v * Math.max(k, 1), 0) % 103
  symbols.push(checksum, C128_STOP)
  let modules = ''
  for (const s of symbols) {
    ;[...C128_PATTERNS[s]].forEach((w, k) => (modules += (k % 2 === 0 ? '1' : '0').repeat(Number(w))))
  }
  return {
    ok: true,
    encoding: {
      symbology: 'code128',
      modules,
      guards: [],
      text: [{ x: modules.length / 2, text: printable(value) }],
      data: value,
      checksum,
      codeSets,
    },
  }
}

const encodeCode39 = (raw: string, withCheck: boolean): BarcodyResult => {
  const data = raw.toUpperCase()
  for (const ch of data) {
    if (!C39_CHARS.includes(ch)) return { ok: false, error: { code: 'code39Char', params: { char: printable(ch) } } }
  }
  let full = data
  let check: BarcodyEncoding['check']
  if (withCheck) {
    const sum = [...data].reduce((s, ch) => s + C39_CHARS.indexOf(ch), 0)
    const c = C39_CHARS[sum % 43]
    full += c
    check = { value: c, computed: true }
  }
  const patterns = [C39_STAR, ...[...full].map((ch) => C39_PATTERNS[C39_CHARS.indexOf(ch)]), C39_STAR]
  const modules = patterns
    .map((p) => [...p].map((w, k) => (k % 2 === 0 ? '1' : '0').repeat(w === '1' ? C39_WIDE : 1)).join(''))
    .join('0')
  return {
    ok: true,
    encoding: {
      symbology: 'code39',
      modules,
      guards: [],
      text: [{ x: modules.length / 2, text: data }],
      data: full,
      check,
    },
  }
}

const escapeXml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)

/** Colors end up inside an SVG shown with v-html, so only hex colors get through. */
const safeColor = (color: string, fallback: string) =>
  /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color.trim()) ? color.trim() : fallback

const luminance = (hex: string) => {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const useBarcody = () => {
  /** Validate `input` for `symbology` and encode it. Empty input is the caller's to handle. */
  const encode = (symbology: BarcodySymbology, input: string, opts: BarcodyEncodeOptions): BarcodyResult => {
    if (symbology === 'code128') return encodeCode128(input, opts.code128Escapes)
    if (symbology === 'code39') return encodeCode39(input, opts.code39Check)
    const length = symbology === 'ean13' ? 13 : symbology === 'ean8' ? 8 : 12
    const parsed = eanDigits(input, length)
    if (!parsed.ok) return parsed
    const encoding =
      symbology === 'ean13'
        ? encodeEan13(parsed.digits)
        : symbology === 'ean8'
          ? encodeEan8(parsed.digits)
          : encodeUpcA(parsed.digits)
    encoding.check = { value: parsed.digits[length - 1], computed: parsed.computed }
    return { ok: true, encoding }
  }

  /**
   * Lay the symbol out in pixels: quiet zone on both sides (wider if a
   * label would be clipped), half the quiet zone above and below, and the
   * text block under the bars.
   */
  const renderSvg = (enc: BarcodyEncoding, opts: BarcodyRenderOptions): BarcodySvg => {
    const x = clampInt(opts.moduleWidth, 1, 10)
    const barHeight = clampInt(opts.barHeight, 10, 600)
    const quiet = clampInt(opts.quietZone, 0, 50)
    const fg = safeColor(opts.fgColor, '#000000')
    const bg = safeColor(opts.bgColor, '#ffffff')
    const symbolModules = enc.modules.length
    const font = FONT_MODULES * x
    const showText = opts.showText && enc.text.some((t) => t.text.length > 0)

    let leftModules = quiet
    let rightModules = quiet
    if (showText) {
      for (const item of enc.text) {
        const half = (item.text.length * MONO_ADVANCE * FONT_MODULES * (item.small ? SMALL_FONT_RATIO : 1)) / 2
        leftModules = Math.max(leftModules, Math.ceil(half - item.x))
        rightModules = Math.max(rightModules, Math.ceil(item.x + half - symbolModules))
      }
    }
    const vPad = Math.round(quiet / 2) * x
    const left = leftModules * x
    const width = left + symbolModules * x + rightModules * x
    const textBlock = showText ? x + font : 0
    const height = vPad * 2 + barHeight + textBlock
    const guardHeight = barHeight + (showText && enc.guards.length > 0 ? GUARD_EXTRA_MODULES * x : 0)

    let d = ''
    let i = 0
    while (i < symbolModules) {
      if (enc.modules[i] !== '1') {
        i++
        continue
      }
      let j = i
      while (j < symbolModules && enc.modules[j] === '1') j++
      const tall = enc.guards.some(([a, b]) => i >= a && i < b)
      d += `M${left + i * x} ${vPad}h${(j - i) * x}v${tall ? guardHeight : barHeight}h-${(j - i) * x}z`
      i = j
    }

    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
      `<rect width="${width}" height="${height}" fill="${bg}"/>`,
      `<path fill="${fg}" shape-rendering="crispEdges" d="${d}"/>`,
    ]
    if (showText) {
      // Baseline at cap height below the top of the text block: digits have no ascender gap.
      const baseline = vPad + barHeight + x + font * 0.74
      parts.push(`<g fill="${fg}" font-family="${FONT_FAMILY}" font-size="${font}" text-anchor="middle">`)
      for (const item of enc.text) {
        const size = item.small ? ` font-size="${round2(font * SMALL_FONT_RATIO)}"` : ''
        parts.push(`<text x="${round2(left + item.x * x)}" y="${round2(baseline)}"${size}>${escapeXml(item.text)}</text>`)
      }
      parts.push('</g>')
    }
    parts.push('</svg>')
    return { svg: parts.join(''), width, height }
  }

  /** Rasterise the SVG at its own pixel size; integer module widths keep the bars sharp. */
  const svgToPng = async ({ svg, width, height }: BarcodySvg): Promise<Blob> => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
    try {
      const img = new Image()
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = () => reject(new Error('PNG_FAILED'))
        img.src = url
      })
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('PNG_FAILED')
      ctx.drawImage(img, 0, 0, width, height)
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG_FAILED'))), 'image/png')
      })
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  /**
   * Scanners read dark bars on a light background; inverted or washed-out
   * colors often fail. A WCAG contrast of 3:1 is a rough stand-in for the
   * reflectance difference a real verifier measures.
   */
  const hasScanContrast = (fgColor: string, bgColor: string): boolean => {
    const fg = luminance(safeColor(fgColor, '#000000'))
    const bg = luminance(safeColor(bgColor, '#ffffff'))
    return fg < bg && (bg + 0.05) / (fg + 0.05) >= 3
  }

  return { encode, renderSvg, svgToPng, hasScanContrast }
}
