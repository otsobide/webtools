/**
 * useSigny
 *
 * Composable powering the Signy tool: turns a drawn, typed or uploaded
 * signature into a PNG and stamps it, plus optional date stamps, onto
 * the pages of a PDF with pdf-lib.
 *
 * This is a visual signature, the digital equivalent of signing a
 * printout: no certificate, no cryptographic seal, nothing PAdES or
 * eIDAS would recognise. The UI says so.
 *
 * Unlike Inky, pages are never rasterized. pdf-lib appends an image to
 * each page's content stream (wrapped so the page's own graphics state
 * can't leak into it), so the text stays selectable and the document
 * keeps its links, form fields and metadata. Existing digital signatures
 * stop validating, as they would after any edit.
 *
 * Dates are stamped as images too. pdf-lib's standard fonts only cover
 * Latin-1, a date in Greek, Hindi or Japanese needs an embedded font
 * file, and an image renders the same in every viewer.
 *
 * Positions are kept in display units: PDF user-space units measured
 * from the top-left corner of the page as pdf.js shows it, after its
 * crop box and /Rotate are applied. `toPdfRect` maps a box back to user
 * space for pdf-lib, using pdf.js's own `view` and `rotate` so the export
 * lands exactly where the preview showed it.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { PDFDocument, degrees } from 'pdf-lib'
import type { PDFImage } from 'pdf-lib'
import { openPdfDocument } from '~/utils/pdfjs'

export type SignyMode = 'draw' | 'type' | 'upload'

export const SIGNY_MODES: SignyMode[] = ['draw', 'type', 'upload']

export type SignyFont = 'script' | 'hand' | 'classic'

export const SIGNY_FONTS: SignyFont[] = ['script', 'hand', 'classic']

/**
 * CSS fonts for typed signatures: system font stacks ending in a generic
 * family. No font files are shipped, so the look depends on the device;
 * the preview is the exact image that gets embedded.
 */
const TYPED_FONTS: Record<SignyFont, (px: number) => string> = {
  script: (px) =>
    `${px}px 'Segoe Script', 'Snell Roundhand', 'Apple Chancery', 'URW Chancery L', Z003, 'Brush Script MT', cursive`,
  hand: (px) => `${px}px 'Bradley Hand', 'Segoe Print', Noteworthy, 'Ink Free', 'Comic Neue', cursive`,
  classic: (px) => `italic ${px}px Georgia, 'Times New Roman', 'Liberation Serif', serif`,
}

/** Logical size of the drawing pad; strokes are stored in these units. */
export const SIGNY_PAD_WIDTH = 600
export const SIGNY_PAD_HEIGHT = 200

export interface SignyPoint {
  x: number
  y: number
}

export interface SignyStroke {
  color: string
  /** Line width in pad units. */
  width: number
  points: SignyPoint[]
}

/** A box in display units (see the header comment). */
export interface SignyBox {
  x: number
  y: number
  w: number
  h: number
}

/** pdf.js's `page.view` ([x0, y0, x1, y1] in user space) and `page.rotate`. */
export interface SignyGeometry {
  view: number[]
  rotate: number
}

/** One image to draw: `page` is 0-based, `image` keys the PNG map. */
export interface SignyStamp extends SignyBox {
  page: number
  image: number
  geometry: SignyGeometry
}

/** Long side of the on-screen page preview, in pixels. */
const PREVIEW_LONG_SIDE = 1400

/** Drawn signatures are rendered at 3x the pad: 1800 px for a full-width stroke. */
const DRAW_SCALE = 3

/** Font size of typed signatures and dates in the PNG, in pixels. */
const TYPED_PX = 120
const DATE_PX = 64

/** Uploaded images are downscaled to this long side before processing. */
const UPLOAD_LONG_SIDE = 2000

/** Pixels fade from opaque to transparent over this luminance range. */
const FEATHER = 40

const newCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(width))
  canvas.height = Math.max(1, Math.ceil(height))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('NO_CONTEXT')
  return { canvas, ctx }
}

/**
 * Stroke through the midpoints between samples with the samples as
 * control points: a cheap quadratic B-spline that smooths the jitter of
 * mouse and touch input without lagging behind the pointer.
 */
const traceStroke = (ctx: CanvasRenderingContext2D, stroke: SignyStroke) => {
  const pts = stroke.points
  ctx.strokeStyle = ctx.fillStyle = stroke.color
  ctx.lineWidth = stroke.width
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (pts.length === 1) {
    ctx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.moveTo(pts[0].x, pts[0].y)
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2
    const my = (pts[i].y + pts[i + 1].y) / 2
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last.x, last.y)
  ctx.stroke()
}

/** Copy `region` of `source` into a new canvas of exactly that size. */
const crop = (source: HTMLCanvasElement, region: { x: number; y: number; width: number; height: number }) => {
  const { canvas, ctx } = newCanvas(region.width, region.height)
  ctx.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height)
  return canvas
}

/** A line of text on a transparent canvas, cropped to its ink plus `pad`. */
const textImage = (text: string, font: string, color: string, pad: number, fullHeight: boolean) => {
  const probe = newCanvas(1, 1).ctx
  probe.font = font
  const m = probe.measureText(text)
  const left = m.actualBoundingBoxLeft
  const width = left + m.actualBoundingBoxRight
  // Dates use the font's line box so every date is the same height,
  // descenders or not; signatures hug their ink, swashes included.
  const ascent = fullHeight ? (m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent) : m.actualBoundingBoxAscent
  const descent = fullHeight ? (m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent) : m.actualBoundingBoxDescent
  const { canvas, ctx } = newCanvas(width + 2 * pad, ascent + descent + 2 * pad)
  ctx.font = font
  ctx.fillStyle = color
  ctx.fillText(text, pad + left, pad + ascent)
  return canvas
}

export const useSigny = () => {
  /** Size of the page as displayed, in user-space units. */
  const displaySize = (g: SignyGeometry) => {
    const w = g.view[2] - g.view[0]
    const h = g.view[3] - g.view[1]
    return g.rotate % 180 ? { width: h, height: w } : { width: w, height: h }
  }

  /**
   * pdf-lib `drawImage` options for a display-space box. pdf-lib pivots
   * the rotation around (x, y), the image's own bottom-left corner, so
   * that's the box's bottom-left corner as displayed, mapped to user
   * space. Rotating the image by the page's /Rotate (counter-clockwise,
   * while viewers turn the page clockwise) makes it upright on screen.
   */
  const toPdfRect = (box: SignyBox, g: SignyGeometry) => {
    const [x0, y0, x1, y1] = g.view
    const dx = box.x
    const dy = box.y + box.h
    let x: number
    let y: number
    switch (g.rotate) {
      case 90:
        x = x0 + dy
        y = y0 + dx
        break
      case 180:
        x = x1 - dx
        y = y0 + dy
        break
      case 270:
        x = x1 - dy
        y = y1 - dx
        break
      default:
        x = x0 + dx
        y = y1 - dy
    }
    return { x, y, width: box.w, height: box.h, rotate: g.rotate }
  }

  /**
   * Fade near-white pixels to transparent, in place. `strength` (0..100)
   * moves the cut-off from pure white down to mid grey; pixels within
   * {@link FEATHER} of it get partial alpha so edges stay smooth.
   */
  const knockOutWhite = (data: Uint8ClampedArray, strength: number) => {
    const cut = 255 - strength * 1.5
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      if (lum >= cut) data[i + 3] = 0
      else if (lum > cut - FEATHER) data[i + 3] = Math.round((data[i + 3] * (cut - lum)) / FEATHER)
    }
  }

  /** Bounding box of the pixels with alpha above `minAlpha`, or null if none. */
  const alphaBounds = (data: Uint8ClampedArray, width: number, height: number, minAlpha = 16) => {
    let x0 = width
    let y0 = height
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] <= minAlpha) continue
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        y1 = y
      }
    }
    return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }
  }

  /** Bounding box of the strokes' ink in pad units, or null if empty. */
  const strokeBounds = (strokes: SignyStroke[]) => {
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (const s of strokes) {
      const r = s.width / 2
      for (const p of s.points) {
        x0 = Math.min(x0, p.x - r)
        y0 = Math.min(y0, p.y - r)
        x1 = Math.max(x1, p.x + r)
        y1 = Math.max(y1, p.y + r)
      }
    }
    return x1 < x0 ? null : { x0, y0, x1, y1 }
  }

  /** Paint the pad: `scale` canvas pixels per pad unit. */
  const drawPad = (canvas: HTMLCanvasElement, strokes: SignyStroke[], scale: number) => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    for (const s of strokes) traceStroke(ctx, s)
  }

  /** The drawn signature at export resolution, cropped to its ink. */
  const renderDrawn = (strokes: SignyStroke[]): HTMLCanvasElement | null => {
    const b = strokeBounds(strokes)
    if (!b) return null
    const pad = 2
    const { canvas, ctx } = newCanvas((b.x1 - b.x0 + 2 * pad) * DRAW_SCALE, (b.y1 - b.y0 + 2 * pad) * DRAW_SCALE)
    ctx.setTransform(DRAW_SCALE, 0, 0, DRAW_SCALE, (pad - b.x0) * DRAW_SCALE, (pad - b.y0) * DRAW_SCALE)
    for (const s of strokes) traceStroke(ctx, s)
    return canvas
  }

  /** A typed name in one of the {@link TYPED_FONTS}, or null if blank. */
  const renderTyped = (name: string, font: SignyFont, color: string): HTMLCanvasElement | null => {
    const text = name.trim()
    if (!text) return null
    return textImage(text, TYPED_FONTS[font](TYPED_PX), color, TYPED_PX * 0.08, false)
  }

  /** A date (or any short text) stamp in the system UI font. */
  const renderDate = (text: string, color: string): HTMLCanvasElement | null => {
    const value = text.trim()
    if (!value) return null
    const font = `500 ${DATE_PX}px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`
    return textImage(value, font, color, DATE_PX * 0.06, true)
  }

  /**
   * An uploaded signature, downscaled, optionally with its white
   * background knocked out, and cropped to what's left. Null when
   * nothing visible remains.
   */
  const renderUpload = (
    bitmap: ImageBitmap,
    removeWhite: boolean,
    strength: number,
  ): HTMLCanvasElement | null => {
    const scale = Math.min(1, UPLOAD_LONG_SIDE / Math.max(bitmap.width, bitmap.height))
    const { canvas, ctx } = newCanvas(bitmap.width * scale, bitmap.height * scale)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
    if (removeWhite) {
      knockOutWhite(img.data, strength)
      ctx.putImageData(img, 0, 0)
    }
    const bounds = alphaBounds(img.data, canvas.width, canvas.height)
    return bounds ? crop(canvas, bounds) : null
  }

  const toPng = (canvas: HTMLCanvasElement) =>
    new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('ENCODE_FAILED'))), 'image/png'),
    )

  /**
   * Open the PDF for the preview. Throws `PASSWORD`, `INVALID_PDF`, or
   * `ENCRYPTED` for files that open but are encrypted against changes:
   * pdf-lib can't write those back without corrupting them.
   */
  const openPdf = async (data: ArrayBuffer): Promise<PDFDocumentProxy> => {
    const pdf = await openPdfDocument(data)
    // pdf.js only reports permissions for encrypted files.
    if ((await pdf.getPermissions()) !== null) {
      void pdf.destroy()
      throw new Error('ENCRYPTED')
    }
    return pdf
  }

  const pageGeometry = async (pdf: PDFDocumentProxy, pageNumber: number): Promise<SignyGeometry> => {
    const page = await pdf.getPage(pageNumber)
    return { view: [...page.view], rotate: page.rotate }
  }

  /** Render page `pageNumber` (1-based) for the preview, with its geometry. */
  const renderPreview = async (pdf: PDFDocumentProxy, pageNumber: number) => {
    const page = await pdf.getPage(pageNumber)
    const natural = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({
      scale: PREVIEW_LONG_SIDE / Math.max(natural.width, natural.height),
    })
    const { canvas } = newCanvas(viewport.width, viewport.height)
    await page.render({ canvas, viewport }).promise
    page.cleanup()
    return { canvas, geometry: { view: [...page.view], rotate: page.rotate } }
  }

  /**
   * Draw every stamp onto the original PDF and return the new bytes.
   * Each PNG in `images` is embedded once however many stamps use it.
   * Throws `ENCRYPTED` for encrypted files.
   */
  const signPdf = async (
    data: ArrayBuffer,
    stamps: SignyStamp[],
    images: Map<number, Blob>,
  ): Promise<Uint8Array> => {
    // updateMetadata: false keeps the document's own Producer and dates.
    const doc = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false })
    if (doc.isEncrypted) throw new Error('ENCRYPTED')
    const embedded = new Map<number, PDFImage>()
    for (const [id, blob] of images) {
      embedded.set(id, await doc.embedPng(new Uint8Array(await blob.arrayBuffer())))
    }
    const pages = doc.getPages()
    for (const stamp of stamps) {
      const page = pages[stamp.page]
      const image = embedded.get(stamp.image)
      if (!page || !image) continue
      const r = toPdfRect(stamp, stamp.geometry)
      page.drawImage(image, { x: r.x, y: r.y, width: r.width, height: r.height, rotate: degrees(r.rotate) })
    }
    return await doc.save()
  }

  return {
    displaySize,
    toPdfRect,
    knockOutWhite,
    alphaBounds,
    strokeBounds,
    drawPad,
    renderDrawn,
    renderTyped,
    renderDate,
    renderUpload,
    toPng,
    openPdf,
    pageGeometry,
    renderPreview,
    signPdf,
  }
}
