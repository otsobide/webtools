/**
 * pdfjs
 *
 * The pdf.js loader shared by the tools that render PDF pages (Inky,
 * Snappy and Signy). pdf.js is ~500 KB gzipped, so it and its worker are
 * only fetched once a PDF is opened, and only once per session.
 *
 * pdf.js also fetches cmaps (CJK text), standard fonts (PDFs that don't
 * embed theirs), wasm decoders (JPEG 2000) and ICC profiles (CMYK) on
 * demand. nuxt.config.ts serves them from node_modules under /pdfjs/.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'

/** Where nuxt.config.ts serves pdf.js's cmaps, fonts, wasm and ICC files. */
const PDFJS_ASSETS = '/pdfjs/'

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null

const loadPdfjs = () =>
  (pdfjsPromise ??= Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
    .then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      return pdfjs
    })
    .catch((err) => {
      pdfjsPromise = null
      throw err
    }))

/**
 * Open a PDF with pdf.js. `data` is transferred to the worker, so the
 * caller's buffer is detached afterwards. Throws `PASSWORD` for
 * password-protected files and `INVALID_PDF` for anything unreadable.
 */
export const openPdfDocument = async (data: ArrayBuffer): Promise<PDFDocumentProxy> => {
  const pdfjs = await loadPdfjs()
  try {
    return await pdfjs.getDocument({
      data: new Uint8Array(data),
      cMapUrl: `${PDFJS_ASSETS}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${PDFJS_ASSETS}standard_fonts/`,
      wasmUrl: `${PDFJS_ASSETS}wasm/`,
      iccUrl: `${PDFJS_ASSETS}iccs/`,
      isEvalSupported: false,
    }).promise
  } catch (err) {
    throw new Error((err as Error).name === 'PasswordException' ? 'PASSWORD' : 'INVALID_PDF')
  }
}
