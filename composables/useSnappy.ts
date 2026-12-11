/**
 * useSnappy
 *
 * Composable powering the Snappy tool: renders PDF pages to PNG, JPG or
 * WebP images with pdf.js and packs several of them into a ZIP.
 *
 * Resolution is chosen in DPI (pixels per inch of the printed page; a
 * PDF point is 1/72 in) and capped by the same canvas limit Inky uses,
 * so a huge page at 600 DPI still renders on iOS Safari, just smaller.
 *
 * There is no zip dependency. The archive is store-only (no
 * compression): PNG, JPG and WebP are already compressed, so deflating
 * them again would cost time for a gain of a few bytes. Entries keep
 * their image as a Blob and only their CRC-32 is computed up front, so a
 * long PDF doesn't have to fit in the JS heap twice. No ZIP64: an
 * archive over 4 GiB or 65,535 files is refused, which no browser tab
 * would survive anyway.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { openPdfDocument } from '~/utils/pdfjs'

export type SnappyFormat = 'png' | 'jpeg' | 'webp'

export const SNAPPY_FORMATS: SnappyFormat[] = ['png', 'jpeg', 'webp']

export const SNAPPY_DPIS = [72, 96, 150, 200, 300, 600]

/** Output of `parseRanges`, same shape as Scissor's. */
export interface SnappyRanges {
  /** Selected pages, 1-based, sorted and deduplicated. */
  pages: number[]
  /** Tokens that aren't a number or an `a-b` range. */
  invalidTokens: string[]
  /** Tokens that fall outside `1..totalPages`. */
  outOfRange: string[]
}

/** Pixel size of a page rendered at some DPI. */
export interface SnappySize {
  width: number
  height: number
  /** pdf.js viewport scale (1 = 72 DPI). */
  scale: number
  /** True when the canvas limit forced a lower resolution than asked. */
  capped: boolean
}

/** One file stored in a ZIP built by `buildZip`. */
export interface SnappyZipEntry {
  name: string
  blob: Blob
  crc: number
}

const MIME: Record<SnappyFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

const EXT: Record<SnappyFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' }

/** iOS Safari refuses to draw into canvases above 16,777,216 pixels. */
const MAX_CANVAS_PIXELS = 16_000_000

/** Safari's longest allowed canvas side; Chrome and Firefox allow more. */
const MAX_CANVAS_SIDE = 16_384

/** Long side of the thumbnails, in pixels (sharp at 2x in the grid). */
const THUMB_LONG_SIDE = 300

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** MS-DOS date and time words, in local time like every unzip tool expects. */
const dosDateTime = (d: Date) => ({
  time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
})

const encode = (canvas: HTMLCanvasElement, format: SnappyFormat, quality: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        // Browsers that can't encode a type silently fall back to PNG.
        if (!blob || blob.type !== MIME[format]) reject(new Error('ENCODE_FAILED'))
        else resolve(blob)
      },
      MIME[format],
      quality,
    ),
  )

/**
 * Render a page at `scale` (1 = 72 DPI) and encode it. The canvas is
 * emptied as soon as it's encoded: its pixels are the largest allocation
 * here, and browsers free detached canvases lazily.
 */
const rasterize = async (
  page: PDFPageProxy,
  scale: number,
  format: SnappyFormat,
  quality: number,
): Promise<Blob> => {
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(viewport.width))
  canvas.height = Math.max(1, Math.round(viewport.height))
  try {
    await page.render({ canvas, viewport }).promise
    return await encode(canvas, format, quality)
  } finally {
    canvas.width = canvas.height = 0
    page.cleanup()
  }
}

export const useSnappy = () => {
  /**
   * Parse page numbers and ranges (`1-3, 5 8-10`) with Scissor's syntax:
   * commas or spaces separate tokens, reversed ranges are flipped, and an
   * empty input selects nothing.
   */
  const parseRanges = (input: string, totalPages: number): SnappyRanges => {
    const pages = new Set<number>()
    const invalidTokens: string[] = []
    const outOfRange: string[] = []
    for (const token of input.split(/[,\s]+/).filter(Boolean)) {
      const m = token.match(/^(\d+)(?:-(\d+))?$/)
      if (!m) {
        invalidTokens.push(token)
        continue
      }
      let from = Number(m[1])
      let to = m[2] === undefined ? from : Number(m[2])
      if (from > to) [from, to] = [to, from]
      if (from < 1 || to > totalPages) {
        outOfRange.push(token)
        continue
      }
      for (let i = from; i <= to; i++) pages.add(i)
    }
    return { pages: [...pages].sort((a, b) => a - b), invalidTokens, outOfRange }
  }

  /** The shortest range text for sorted pages: `[1, 2, 3, 5]` → `1-3, 5`. */
  const formatRanges = (pages: number[]): string => {
    const out: string[] = []
    for (let i = 0; i < pages.length; i++) {
      const start = pages[i]
      while (pages[i + 1] === pages[i] + 1) i++
      out.push(start === pages[i] ? `${start}` : `${start}-${pages[i]}`)
    }
    return out.join(', ')
  }

  /**
   * Pixel size of a `widthPt` × `heightPt` page at `dpi`, scaled down
   * when it would exceed the canvas limits.
   */
  const outputSize = (widthPt: number, heightPt: number, dpi: number): SnappySize => {
    const wanted = dpi / 72
    const scale = Math.min(
      wanted,
      Math.sqrt(MAX_CANVAS_PIXELS / (widthPt * heightPt)),
      MAX_CANVAS_SIDE / Math.max(widthPt, heightPt),
    )
    return {
      width: Math.max(1, Math.round(widthPt * scale)),
      height: Math.max(1, Math.round(heightPt * scale)),
      scale,
      capped: scale < wanted,
    }
  }

  /** `report-p07.png`: page numbers padded to the page count's width. */
  const fileName = (base: string, page: number, totalPages: number, format: SnappyFormat) =>
    `${base}-p${String(page).padStart(String(totalPages).length, '0')}.${EXT[format]}`

  /** Read a Blob once to checksum it; only the Blob is kept. */
  const zipEntry = async (name: string, blob: Blob): Promise<SnappyZipEntry> => ({
    name,
    blob,
    crc: crc32(new Uint8Array(await blob.arrayBuffer())),
  })

  /**
   * A store-only ZIP of `entries`, all stamped with `date`. Names are
   * written as UTF-8 (flag bit 11). Throws `ZIP_TOO_LARGE` past the
   * classic format's limits.
   */
  const buildZip = (entries: SnappyZipEntry[], date = new Date()): Blob => {
    const { time, date: day } = dosDateTime(date)
    const utf8 = new TextEncoder()
    const parts: BlobPart[] = []
    const central: Uint8Array[] = []
    let offset = 0

    for (const entry of entries) {
      const name = utf8.encode(entry.name)
      const size = entry.blob.size

      const local = new Uint8Array(30 + name.length)
      const lv = new DataView(local.buffer)
      lv.setUint32(0, 0x04034b50, true)
      lv.setUint16(4, 10, true) // version needed: 1.0, stored
      lv.setUint16(6, 0x0800, true) // UTF-8 names
      lv.setUint16(8, 0, true) // method: stored
      lv.setUint16(10, time, true)
      lv.setUint16(12, day, true)
      lv.setUint32(14, entry.crc, true)
      lv.setUint32(18, size, true)
      lv.setUint32(22, size, true)
      lv.setUint16(26, name.length, true)
      local.set(name, 30)

      const header = new Uint8Array(46 + name.length)
      const cv = new DataView(header.buffer)
      cv.setUint32(0, 0x02014b50, true)
      // Made by Unix, not MS-DOS: Info-ZIP's unzip reads DOS-made names
      // as CP437 despite the UTF-8 flag. Unix attributes: rw-r--r-- file.
      cv.setUint16(4, (3 << 8) | 20, true)
      cv.setUint16(6, 10, true)
      cv.setUint16(8, 0x0800, true)
      cv.setUint16(10, 0, true)
      cv.setUint16(12, time, true)
      cv.setUint16(14, day, true)
      cv.setUint32(16, entry.crc, true)
      cv.setUint32(20, size, true)
      cv.setUint32(24, size, true)
      cv.setUint16(28, name.length, true)
      cv.setUint32(38, 0o100644 * 0x10000, true)
      cv.setUint32(42, offset, true)
      header.set(name, 46)
      central.push(header)

      parts.push(local, entry.blob)
      offset += local.length + size
      if (offset > 0xffffffff) throw new Error('ZIP_TOO_LARGE')
    }
    if (entries.length > 0xffff) throw new Error('ZIP_TOO_LARGE')

    const centralSize = central.reduce((n, h) => n + h.length, 0)
    if (offset + centralSize > 0xffffffff) throw new Error('ZIP_TOO_LARGE')
    const end = new Uint8Array(22)
    const ev = new DataView(end.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(8, entries.length, true)
    ev.setUint16(10, entries.length, true)
    ev.setUint32(12, centralSize, true)
    ev.setUint32(16, offset, true)

    return new Blob([...parts, ...central, end] as BlobPart[], { type: 'application/zip' })
  }

  /** Whether this browser's canvas can encode `format` (Safari can't do WebP). */
  const canEncode = (format: SnappyFormat): boolean => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    return canvas.toDataURL(MIME[format]).startsWith(`data:${MIME[format]}`)
  }

  /**
   * Render page `pageNumber` (1-based) at `dpi`, capped like
   * `outputSize`, and encode it. `quality` (0..1) is for JPG and WebP.
   */
  const renderPage = async (
    pdf: PDFDocumentProxy,
    pageNumber: number,
    dpi: number,
    format: SnappyFormat,
    quality: number,
  ): Promise<Blob> => {
    const page = await pdf.getPage(pageNumber)
    const { width, height } = page.getViewport({ scale: 1 })
    return await rasterize(page, outputSize(width, height, dpi).scale, format, quality)
  }

  /** A small JPEG of the page for the grid, plus its size in points. */
  const renderThumbnail = async (pdf: PDFDocumentProxy, pageNumber: number) => {
    const page = await pdf.getPage(pageNumber)
    const { width, height } = page.getViewport({ scale: 1 })
    const blob = await rasterize(page, THUMB_LONG_SIDE / Math.max(width, height), 'jpeg', 0.8)
    return { blob, width, height }
  }

  return {
    parseRanges,
    formatRanges,
    outputSize,
    fileName,
    zipEntry,
    buildZip,
    canEncode,
    openPdf: openPdfDocument,
    renderPage,
    renderThumbnail,
  }
}
