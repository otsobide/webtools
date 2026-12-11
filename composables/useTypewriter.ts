/**
 * useTypewriter
 *
 * Composable powering the Typewriter tool: turns an image into ASCII art.
 * The image is drawn onto a small canvas with one sample per character
 * (2×4 per braille character), and each sample's brightness picks a
 * character from a ramp ordered from empty to dense.
 *
 * Monospace cells are taller than they are wide, so the row count is
 * columns × (cell width ÷ cell height) × the image's height ÷ width. The
 * same ratio sets the line height of the preview and of the PNG, so both
 * show the shape the text takes wherever its cells have that ratio.
 *
 * Ink is dark on a light background; invert flips that for light text on
 * a dark background, like a terminal. Transparent pixels are composited
 * over whichever background is in use first, so they always come out
 * blank.
 *
 * Braille packs 2×4 dots into each character, four times the detail of a
 * ramp at the same width but only on or off per dot, so it uses
 * Floyd–Steinberg dithering by default to keep the midtones.
 *
 * Color mode tints each character with its cell's average color, reduced
 * to #rgb so neighbors often share one span in the preview HTML. The text
 * that's copied or saved as .txt is always plain.
 */

export type TypewriterRamp = 'classic' | 'detailed' | 'blocks' | 'braille'

export const TYPEWRITER_RAMPS: TypewriterRamp[] = ['classic', 'detailed', 'blocks', 'braille']

export const TYPEWRITER_LIMITS = {
  minColumns: 10,
  maxColumns: 400,
  /** Very tall images get fewer columns instead of thousands of rows. */
  maxRows: 500,
}

export interface TypewriterOptions {
  columns: number
  ramp: TypewriterRamp
  invert: boolean
  /** -100..100 */
  brightness: number
  /** -100..100 */
  contrast: number
  /** Character cell width ÷ height; 1 means no correction. */
  aspect: number
  color: boolean
  /** Braille only. */
  dither: boolean
}

export interface TypewriterGrid {
  columns: number
  rows: number
  /** Size of the sampling canvas: one pixel per character, or 2×4 for braille. */
  sampleW: number
  sampleH: number
}

export interface AsciiArt {
  columns: number
  rows: number
  /** One string per row, exactly `columns` characters each (all in the BMP). */
  lines: string[]
  /** `#rgb` per character when color is on. */
  colors: string[][] | null
}

/** Ramps run from no ink to full ink. */
const RAMP_CHARS: Record<Exclude<TypewriterRamp, 'braille'>, string> = {
  classic: ' .:-=+*#%@',
  // Paul Bourke's 70-level ramp, reversed.
  detailed: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  blocks: ' ░▒▓█',
}

const BRAILLE_BLANK = '⠀'

/** Unicode braille dot bits, indexed by row (0–3) then column (0–1). */
const BRAILLE_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

const FONT_STACK = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"

/** iOS Safari refuses to draw into canvases above 16,777,216 pixels. */
const MAX_CANVAS_PIXELS = 16_000_000

/** Long side of the decoded copy every conversion samples from. */
const WORK_LONG_SIDE = 2048

const PAPER = '#ffffff'
const INK = '#1f1b16'
const NIGHT = '#16130f'
const GLOW = '#f2eee8'

const isBlank = (ch: string) => ch === ' ' || ch === BRAILLE_BLANK

const gridFor = (imgW: number, imgH: number, o: TypewriterOptions): TypewriterGrid => {
  const { minColumns, maxColumns, maxRows } = TYPEWRITER_LIMITS
  const rowsFor = (cols: number) => Math.max(1, Math.round((cols * o.aspect * imgH) / imgW))
  let columns = Math.min(maxColumns, Math.max(minColumns, Math.round(o.columns)))
  let rows = rowsFor(columns)
  if (rows > maxRows) {
    columns = Math.max(1, Math.floor((columns * maxRows) / rows))
    rows = Math.min(maxRows, rowsFor(columns))
  }
  const braille = o.ramp === 'braille'
  return { columns, rows, sampleW: columns * (braille ? 2 : 1), sampleH: rows * (braille ? 4 : 1) }
}

/**
 * Brightness shifts by up to half the range; contrast scales around mid
 * grey from ¼× to 4×, symmetric on a log scale. Returned as a lookup table
 * over 0–255 input values, output in 0–1.
 */
const toneTable = (brightness: number, contrast: number): Float32Array => {
  const k = Math.pow(4, contrast / 100)
  const offset = brightness / 200
  const lut = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    lut[i] = Math.min(1, Math.max(0, (i / 255 - 0.5) * k + 0.5 + offset))
  }
  return lut
}

const hex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 15).toString(16)

/**
 * Convert RGBA samples (`grid.sampleW`×`grid.sampleH`, already composited
 * over the background) into characters and, optionally, colors.
 */
const convert = (data: Uint8ClampedArray, grid: TypewriterGrid, o: TypewriterOptions): AsciiArt => {
  const { columns, rows, sampleW, sampleH } = grid
  const lut = toneTable(o.brightness, o.contrast)
  const n = sampleW * sampleH
  const ink = new Float32Array(n)
  const red = o.color ? new Float32Array(n) : null
  const green = o.color ? new Float32Array(n) : null
  const blue = o.color ? new Float32Array(n) : null
  for (let i = 0; i < n; i++) {
    const r = lut[data[i * 4]]
    const g = lut[data[i * 4 + 1]]
    const b = lut[data[i * 4 + 2]]
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    ink[i] = o.invert ? luma : 1 - luma
    if (red && green && blue) {
      red[i] = r
      green[i] = g
      blue[i] = b
    }
  }

  const lines: string[] = []
  const colors: string[][] | null = o.color ? [] : null
  const cw = o.ramp === 'braille' ? 2 : 1
  const ch = o.ramp === 'braille' ? 4 : 1

  if (o.ramp === 'braille') {
    if (o.dither) {
      // Floyd–Steinberg: push each dot's rounding error onto unvisited neighbors.
      for (let y = 0; y < sampleH; y++) {
        for (let x = 0; x < sampleW; x++) {
          const i = y * sampleW + x
          const on = ink[i] >= 0.5 ? 1 : 0
          const err = ink[i] - on
          ink[i] = on
          if (x + 1 < sampleW) ink[i + 1] += (err * 7) / 16
          if (y + 1 < sampleH) {
            if (x > 0) ink[i + sampleW - 1] += (err * 3) / 16
            ink[i + sampleW] += (err * 5) / 16
            if (x + 1 < sampleW) ink[i + sampleW + 1] += err / 16
          }
        }
      }
    }
    for (let row = 0; row < rows; row++) {
      let line = ''
      for (let col = 0; col < columns; col++) {
        let bits = 0
        for (let dy = 0; dy < 4; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            if (ink[(row * 4 + dy) * sampleW + col * 2 + dx] >= 0.5) bits |= BRAILLE_BITS[dy][dx]
          }
        }
        line += String.fromCharCode(0x2800 + bits)
      }
      lines.push(line)
    }
  } else {
    const ramp = RAMP_CHARS[o.ramp]
    const levels = ramp.length
    for (let row = 0; row < rows; row++) {
      let line = ''
      for (let col = 0; col < columns; col++) {
        const level = Math.floor(ink[row * sampleW + col] * levels)
        line += ramp[Math.min(levels - 1, Math.max(0, level))]
      }
      lines.push(line)
    }
  }

  if (colors && red && green && blue) {
    const cell = cw * ch
    for (let row = 0; row < rows; row++) {
      const rowColors: string[] = []
      for (let col = 0; col < columns; col++) {
        let r = 0
        let g = 0
        let b = 0
        for (let dy = 0; dy < ch; dy++) {
          for (let dx = 0; dx < cw; dx++) {
            const i = (row * ch + dy) * sampleW + col * cw + dx
            r += red[i]
            g += green[i]
            b += blue[i]
          }
        }
        rowColors.push(`#${hex(r / cell)}${hex(g / cell)}${hex(b / cell)}`)
      }
      colors.push(rowColors)
    }
  }

  return { columns, rows, lines, colors }
}

/** Plain text for the clipboard and the .txt file. */
const toText = (art: AsciiArt): string => art.lines.map((l) => l.trimEnd()).join('\n')

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Colored preview markup: one span per run of equal color, with blank
 * cells joining whatever run they're in since they have no ink to color.
 */
const toHtml = (art: AsciiArt): string => {
  if (!art.colors) return escapeHtml(art.lines.join('\n'))
  const out: string[] = []
  for (let row = 0; row < art.rows; row++) {
    const line = art.lines[row]
    const rowColors = art.colors[row]
    let html = ''
    let run = ''
    let runColor: string | null = null
    const flush = () => {
      if (!run) return
      html += runColor ? `<span style="color:${runColor}">${escapeHtml(run)}</span>` : escapeHtml(run)
      run = ''
    }
    for (let col = 0; col < art.columns; col++) {
      const c = line[col]
      if (!isBlank(c) && rowColors[col] !== runColor) {
        flush()
        runColor = rowColors[col]
      }
      run += c
    }
    flush()
    out.push(html)
  }
  return out.join('\n')
}

/** A few characters of each ramp, for the picker. */
const rampSample = (ramp: TypewriterRamp): string => {
  if (ramp === 'braille') return '⠁⠃⠇⡇⣇⣧⣷⣿'
  const chars = RAMP_CHARS[ramp].slice(1)
  if (chars.length <= 10) return chars
  return Array.from({ length: 10 }, (_, i) => chars[Math.round((i * (chars.length - 1)) / 9)]).join('')
}

const encodePng = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('ENCODE_FAILED'))), 'image/png'),
  )

export const useTypewriter = () => {
  /**
   * Decode `file` upright into a canvas no longer than {@link WORK_LONG_SIDE},
   * plus the original size for display.
   */
  const loadImage = async (
    file: File,
  ): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }> => {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    try {
      const scale = Math.min(1, WORK_LONG_SIDE / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('NO_CONTEXT')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return { canvas, width: bitmap.width, height: bitmap.height }
    } finally {
      bitmap.close()
    }
  }

  /** RGBA samples of `source` on the sampling grid, over the right background. */
  const sample = (source: HTMLCanvasElement, grid: TypewriterGrid, invert: boolean): Uint8ClampedArray => {
    const canvas = document.createElement('canvas')
    canvas.width = grid.sampleW
    canvas.height = grid.sampleH
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('NO_CONTEXT')
    ctx.fillStyle = invert ? '#000' : '#fff'
    ctx.fillRect(0, 0, grid.sampleW, grid.sampleH)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, grid.sampleW, grid.sampleH)
    return ctx.getImageData(0, 0, grid.sampleW, grid.sampleH).data
  }

  /**
   * Draw `art` as a PNG with the same cell shape as the preview. Each
   * character is placed in its own cell rather than drawn as a line of
   * text, so glyphs borrowed from a fallback font (braille, shades) can't
   * drift out of the grid.
   */
  const renderPng = async (art: AsciiArt, o: { invert: boolean; aspect: number }): Promise<Blob> => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('NO_CONTEXT')

    // About 2400 px wide, but never smaller than 8 px or larger than 20 px text.
    let fontPx = Math.max(8, Math.min(20, Math.floor(2400 / (art.columns * 0.6))))
    ctx.font = `${fontPx}px ${FONT_STACK}`
    const ratio = (ctx.measureText('M').width || fontPx * 0.6) / fontPx
    const sizeFor = (px: number) => {
      const cellW = px * ratio
      const pad = Math.round(cellW * 2)
      return {
        cellW,
        cellH: cellW / o.aspect,
        pad,
        width: Math.ceil(art.columns * cellW + pad * 2),
        height: Math.ceil(art.rows * (cellW / o.aspect) + pad * 2),
      }
    }
    let size = sizeFor(fontPx)
    if (size.width * size.height > MAX_CANVAS_PIXELS) {
      fontPx *= Math.sqrt(MAX_CANVAS_PIXELS / (size.width * size.height))
      size = sizeFor(fontPx)
    }

    canvas.width = size.width
    canvas.height = size.height
    try {
      // Resizing reset the context state.
      ctx.fillStyle = o.invert ? NIGHT : PAPER
      ctx.fillRect(0, 0, size.width, size.height)
      ctx.font = `${fontPx}px ${FONT_STACK}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const ink = o.invert ? GLOW : INK
      let current = ''
      for (let row = 0; row < art.rows; row++) {
        const line = art.lines[row]
        const y = size.pad + (row + 0.5) * size.cellH
        for (let col = 0; col < art.columns; col++) {
          const c = line[col]
          if (isBlank(c)) continue
          const color = art.colors?.[row][col] ?? ink
          if (color !== current) ctx.fillStyle = current = color
          ctx.fillText(c, size.pad + (col + 0.5) * size.cellW, y)
        }
      }
      return await encodePng(canvas)
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  }

  return { gridFor, convert, toText, toHtml, rampSample, loadImage, sample, renderPng }
}
