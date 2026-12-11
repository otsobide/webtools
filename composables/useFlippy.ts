/**
 * useFlippy
 *
 * Composable powering the Flippy tool: rotates images in 90° steps or by
 * any angle, mirrors them horizontally or vertically, and re-encodes them
 * as PNG, JPEG or WebP. A batch shares one transform.
 *
 * The transform is a 2×2 matrix applied around the image center, and the
 * canvas is sized to the rotated bounding box, so a free angle never crops
 * a corner. The uncovered corners get the background color or stay
 * transparent. Quarter turns and flips map pixels 1:1 with smoothing off,
 * so a PNG export keeps every pixel.
 *
 * The buttons act on the image as it looks on screen: "flip horizontal"
 * always mirrors left and right, and "rotate clockwise" always turns
 * clockwise, even after a flip. That's why the state is quarter turns plus
 * a fine angle plus two flips, composed as R(angle)·F·R(quarter), why a
 * quarter turn changes direction when exactly one flip is on, and why a
 * flip negates the fine angle.
 *
 * EXIF orientation: phones store photos sideways plus a tag saying how to
 * turn them. The canvas re-encode drops EXIF, so the orientation has to end
 * up in the pixels. `createImageBitmap` with `imageOrientation: 'from-image'`
 * should apply it, but engines haven't always agreed, so a one-off probe
 * decodes a tiny JPEG tagged "rotate 90°" and checks its size. If the
 * engine ignored the tag, the orientation read from the file's own JPEG
 * header is folded into the transform by hand. Only JPEG EXIF is read;
 * other formats are drawn the way the engine decodes them.
 */

/** Encoders offered for the download. */
export type FlippyFormat = 'png' | 'jpeg' | 'webp'

/** What the user picks: a fixed encoder, or each file's own format. */
export type FlippyFormatChoice = 'original' | FlippyFormat

export const FLIPPY_FORMAT_CHOICES: FlippyFormatChoice[] = ['original', 'png', 'jpeg', 'webp']

/** On-screen transform. The fine angle is in degrees, positive is clockwise. */
export interface FlipTransform {
  quarter: 0 | 1 | 2 | 3
  angle: number
  flipH: boolean
  flipV: boolean
}

/** Linear part of a canvas transform: (x, y) → (a·x + c·y, b·x + d·y). */
export interface FlipMatrix {
  a: number
  b: number
  c: number
  d: number
}

export const FLIPPY_IDENTITY: FlipTransform = { quarter: 0, angle: 0, flipH: false, flipV: false }

/** iOS Safari refuses to draw into canvases above 16,777,216 pixels. */
const MAX_CANVAS_PIXELS = 16_000_000

const MIME: Record<FlippyFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

/** Exact quarter-turn matrices: cos(90°) in floating point is not 0. */
const QUARTERS: FlipMatrix[] = [
  { a: 1, b: 0, c: 0, d: 1 },
  { a: 0, b: 1, c: -1, d: 0 },
  { a: -1, b: 0, c: 0, d: -1 },
  { a: 0, b: -1, c: 1, d: 0 },
]

/** EXIF orientation 1–8 as the matrix that turns stored pixels upright. */
const ORIENTATIONS: FlipMatrix[] = [
  QUARTERS[0],
  QUARTERS[0],
  { a: -1, b: 0, c: 0, d: 1 }, // 2: mirrored
  QUARTERS[2], // 3: upside down
  { a: 1, b: 0, c: 0, d: -1 }, // 4: mirrored vertically
  { a: 0, b: 1, c: 1, d: 0 }, // 5: transposed
  QUARTERS[1], // 6: needs 90° clockwise
  { a: 0, b: -1, c: -1, d: 0 }, // 7: transversed
  QUARTERS[3], // 8: needs 90° counter-clockwise
]

/** `m1·m2`: apply `m2` first, then `m1`. */
const multiply = (m1: FlipMatrix, m2: FlipMatrix): FlipMatrix => ({
  a: m1.a * m2.a + m1.c * m2.b,
  b: m1.b * m2.a + m1.d * m2.b,
  c: m1.a * m2.c + m1.c * m2.d,
  d: m1.b * m2.c + m1.d * m2.d,
})

const isExact = (m: FlipMatrix) => [m.a, m.b, m.c, m.d].every((v) => v === 0 || v === 1 || v === -1)

/** Normalize to (-180, 180] so the slider and the number field agree. */
const wrapAngle = (deg: number) => {
  const r = ((deg % 360) + 360) % 360
  return r > 180 ? r - 360 : r
}

/** Turn 90° clockwise (`dir` 1) or counter-clockwise (`dir` -1) on screen. */
const rotateQuarter = (t: FlipTransform, dir: 1 | -1): FlipTransform => {
  const mirrored = t.flipH !== t.flipV
  const step = mirrored ? -dir : dir
  return { ...t, quarter: ((((t.quarter + step) % 4) + 4) % 4) as FlipTransform['quarter'] }
}

/** Mirror along the on-screen axis; the fine tilt mirrors with the picture. */
const flip = (t: FlipTransform, axis: 'h' | 'v'): FlipTransform => ({
  ...t,
  angle: t.angle === 0 ? 0 : wrapAngle(-t.angle),
  flipH: axis === 'h' ? !t.flipH : t.flipH,
  flipV: axis === 'v' ? !t.flipV : t.flipV,
})

/**
 * Matrix for the on-screen transform applied to pixels that still need
 * EXIF `orientation` (1 when the decoder already turned them upright).
 */
const transformMatrix = (t: FlipTransform, orientation = 1): FlipMatrix => {
  const f: FlipMatrix = { a: t.flipH ? -1 : 1, b: 0, c: 0, d: t.flipV ? -1 : 1 }
  let m = multiply(f, multiply(QUARTERS[t.quarter], ORIENTATIONS[orientation] ?? QUARTERS[0]))
  const angle = wrapAngle(t.angle)
  if (angle !== 0) {
    const rad = (angle * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    m = multiply({ a: cos, b: sin, c: -sin, d: cos }, m)
  }
  return m
}

/**
 * Bounding box of a `w`×`h` image under `m`. Exact matrices give exact
 * integers; a free angle rounds up so no edge pixel is cut, after shaving
 * the float noise that would otherwise add a pixel.
 */
const outputSize = (w: number, h: number, m: FlipMatrix): { width: number; height: number } => {
  const width = Math.abs(m.a) * w + Math.abs(m.c) * h
  const height = Math.abs(m.b) * w + Math.abs(m.d) * h
  return {
    width: Math.max(1, Math.ceil(width - 1e-6)),
    height: Math.max(1, Math.ceil(height - 1e-6)),
  }
}

/** Each file's own format if the encoder can write it, otherwise PNG. */
const resolveFormat = (choice: FlippyFormatChoice, mime: string): FlippyFormat => {
  if (choice !== 'original') return choice
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpeg'
  if (mime === 'image/webp') return 'webp'
  return 'png'
}

/** Extension for what the encoder actually produced (Safari writes PNG when asked for WebP). */
const extForMime = (mime: string): string =>
  mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'

const u16 = (b: Uint8Array, p: number, le: boolean) =>
  le ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1]

const u32 = (b: Uint8Array, p: number, le: boolean) =>
  le
    ? (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0
    : ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0

/** Orientation tag (1–8) from a TIFF block, or 1. */
const readTiffOrientation = (b: Uint8Array, start: number, end: number): number => {
  if (start + 8 > end) return 1
  const order = String.fromCharCode(b[start], b[start + 1])
  if (order !== 'II' && order !== 'MM') return 1
  const le = order === 'II'
  if (u16(b, start + 2, le) !== 42) return 1
  const ifd = start + u32(b, start + 4, le)
  if (ifd + 2 > end) return 1
  const count = u16(b, ifd, le)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return 1
    if (u16(b, entry, le) === 0x0112) {
      const value = u16(b, entry + 8, le)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

/**
 * EXIF orientation of a JPEG, read from its first bytes (the APP1 segment
 * sits before the image data). Returns 1 for anything else.
 */
const readJpegOrientation = (b: Uint8Array): number => {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1
  let p = 2
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return 1
    const marker = b[p + 1]
    if (marker === 0xff) {
      p++
      continue
    }
    // Start of scan or end of image: no EXIF before the pixels.
    if (marker === 0xda || marker === 0xd9) return 1
    const len = (b[p + 2] << 8) | b[p + 3]
    if (len < 2) return 1
    const end = Math.min(b.length, p + 2 + len)
    if (
      marker === 0xe1 &&
      len >= 14 &&
      String.fromCharCode(...b.subarray(p + 4, p + 10)) === 'Exif\0\0'
    ) {
      return readTiffOrientation(b, p + 10, end)
    }
    p += 2 + len
  }
  return 1
}

/** Insert a minimal EXIF segment carrying only `orientation` right after SOI. */
const withExifOrientation = (jpeg: Uint8Array, orientation: number): Uint8Array => {
  // prettier-ignore
  const app1 = [
    0xff, 0xe1, 0x00, 0x22, // APP1, length 34
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD0 at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, // Orientation, SHORT, count 1
    0x00, orientation, 0x00, 0x00, // value
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]
  const out = new Uint8Array(jpeg.length + app1.length)
  out.set(jpeg.subarray(0, 2), 0)
  out.set(app1, 2)
  out.set(jpeg.subarray(2), 2 + app1.length)
  return out
}

let probe: Promise<boolean> | null = null

/**
 * Whether `createImageBitmap` turns EXIF-tagged JPEGs upright: a 2×1 JPEG
 * tagged "rotate 90°" must come back 1×2. If the probe itself fails, the
 * spec default (it does) is assumed.
 */
const decoderAppliesOrientation = (): Promise<boolean> =>
  (probe ??= (async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 1
    canvas.getContext('2d')?.fillRect(0, 0, 2, 1)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg'))
    if (!blob) return true
    const tagged = withExifOrientation(new Uint8Array(await blob.arrayBuffer()), 6)
    const bitmap = await createImageBitmap(new Blob([tagged as BlobPart], { type: 'image/jpeg' }), {
      imageOrientation: 'from-image',
    })
    const applied = bitmap.width === 1 && bitmap.height === 2
    bitmap.close()
    return applied
  })().catch(() => true))

export const useFlippy = () => {
  /**
   * Decode `file`. `orientation` is what's left to apply by hand: 1 when
   * the decoder already honored the EXIF tag or there is none.
   */
  const decode = async (file: File): Promise<{ bitmap: ImageBitmap; orientation: number }> => {
    const [bitmap, applied] = await Promise.all([
      createImageBitmap(file, { imageOrientation: 'from-image' }),
      decoderAppliesOrientation(),
    ])
    if (applied) return { bitmap, orientation: 1 }
    const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer())
    return { bitmap, orientation: readJpegOrientation(head) }
  }

  /**
   * Draw `source` (`w`×`h`) through `m` into `canvas`, sized to the
   * bounding box and scaled by `scale`. `background` null leaves the
   * uncovered area transparent.
   */
  const render = (
    canvas: HTMLCanvasElement,
    source: CanvasImageSource,
    w: number,
    h: number,
    m: FlipMatrix,
    background: string | null,
    scale = 1,
  ): void => {
    const size = outputSize(w * scale, h * scale, m)
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('NO_CONTEXT')
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, size.width, size.height)
    }
    // Quarter turns and flips at full size are a pure pixel shuffle.
    ctx.imageSmoothingEnabled = !(scale === 1 && isExact(m))
    ctx.imageSmoothingQuality = 'high'
    ctx.setTransform(m.a * scale, m.b * scale, m.c * scale, m.d * scale, size.width / 2, size.height / 2)
    ctx.drawImage(source, -w / 2, -h / 2, w, h)
  }

  /** Upright copy of a decoded image whose long side is at most `longSide`. */
  const uprightCopy = (
    bitmap: ImageBitmap,
    orientation: number,
    longSide: number,
  ): HTMLCanvasElement => {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height))
    render(canvas, bitmap, bitmap.width, bitmap.height, transformMatrix(FLIPPY_IDENTITY, orientation), null, scale)
    return canvas
  }

  const encode = (canvas: HTMLCanvasElement, format: FlippyFormat, quality: number) =>
    new Promise<Blob>((resolve, reject) => {
      const q = format === 'png' ? undefined : Math.max(0, Math.min(1, quality / 100))
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('ENCODE_FAILED'))),
        MIME[format],
        q,
      )
    })

  /**
   * Full-resolution export of one file. JPEG has no alpha, so it always
   * gets the background color. When the engine can't allocate the full
   * canvas, retries below {@link MAX_CANVAS_PIXELS} and says so.
   */
  const exportImage = async (
    file: File,
    t: FlipTransform,
    opts: { format: FlippyFormat; quality: number; background: string; transparent: boolean },
  ): Promise<{ blob: Blob; width: number; height: number; downscaled: boolean }> => {
    const { bitmap, orientation } = await decode(file)
    const m = transformMatrix(t, orientation)
    const fill = opts.format === 'jpeg' || !opts.transparent ? opts.background : null

    const attempt = async (scale: number) => {
      // A fresh canvas each time: one whose allocation failed may stay broken.
      const canvas = document.createElement('canvas')
      try {
        render(canvas, bitmap, bitmap.width, bitmap.height, m, fill, scale)
        const blob = await encode(canvas, opts.format, opts.quality)
        return { blob, width: canvas.width, height: canvas.height, downscaled: scale < 1 }
      } finally {
        // Safari holds canvas memory until the size drops; batches add up.
        canvas.width = 0
        canvas.height = 0
      }
    }

    try {
      return await attempt(1)
    } catch (err) {
      const full = outputSize(bitmap.width, bitmap.height, m)
      const scale = Math.sqrt(MAX_CANVAS_PIXELS / (full.width * full.height))
      if (scale >= 1) throw err
      return await attempt(scale)
    } finally {
      bitmap.close()
    }
  }

  return {
    rotateQuarter,
    flip,
    wrapAngle,
    transformMatrix,
    outputSize,
    resolveFormat,
    extForMime,
    readJpegOrientation,
    withExifOrientation,
    decode,
    render,
    uprightCopy,
    exportImage,
  }
}
