<script setup lang="ts">
/**
 * Snappy.vue
 *
 * PDF dropzone, output settings (format, quality for JPG/WebP, DPI
 * preset), a page-range input kept in sync with a clickable thumbnail
 * grid, and a Download button that saves one image or a ZIP of all the
 * selected pages. Each thumbnail also downloads its own page.
 *
 * The range text is the single source of truth for the selection:
 * clicking a thumbnail rewrites it with `formatRanges`. Thumbnails are
 * rendered one at a time in the background and kept as small JPEG blob
 * URLs, never as canvases, so a long PDF doesn't eat the tab's memory.
 * Exports also render one page at a time, and Cancel stops between pages.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { SnappyFormat, SnappyZipEntry } from '~/composables/useSnappy'
import { SNAPPY_DPIS, SNAPPY_FORMATS } from '~/composables/useSnappy'

const { t } = useI18n()
const {
  parseRanges,
  formatRanges,
  outputSize,
  fileName,
  zipEntry,
  buildZip,
  canEncode,
  openPdf,
  renderPage,
  renderThumbnail,
} = useSnappy()

// shallowRef: pdf.js objects use private class fields, which throw when
// accessed through Vue's deep reactive proxies.
const source = shallowRef<{ file: File; pdf: PDFDocumentProxy } | null>(null)
const thumbs = ref<(string | null)[]>([])
const sizes = ref<({ width: number; height: number } | null)[]>([])
const rangesInput = ref('')

const format = ref<SnappyFormat>('png')
const quality = ref(90)
const dpi = ref(150)
const webpSupported = ref(true)

const isDragging = ref(false)
const isOpening = ref(false)
const isProcessing = ref(false)
const isCancelling = ref(false)
const progress = ref({ done: 0, total: 0 })
const errorMessage = ref<string | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)

let thumbToken = 0
let cancelRequested = false

const pageCount = computed(() => source.value?.pdf.numPages ?? 0)
const parsed = computed(() => parseRanges(rangesInput.value, pageCount.value))
const selected = computed(() => new Set(parsed.value.pages))
const lossy = computed(() => format.value !== 'png')

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const subtitle = computed(() => {
  const s = source.value
  return s ? `${t('snappy.pages', { n: s.pdf.numPages })} · ${formatBytes(s.file.size)}` : ''
})

/** Pixel size of the first selected page whose size is known. */
const sampleSize = computed(() => {
  const page = parsed.value.pages.find((n) => sizes.value[n - 1])
  const size = page ? sizes.value[page - 1] : null
  if (!page || !size) return null
  return { page, ...outputSize(size.width, size.height, dpi.value) }
})

const anyCapped = computed(() =>
  parsed.value.pages.some((n) => {
    const size = sizes.value[n - 1]
    return size ? outputSize(size.width, size.height, dpi.value).capped : false
  }),
)

const downloadLabel = computed(() => {
  if (isProcessing.value) {
    return t('snappy.actions.rendering', {
      n: Math.min(progress.value.done + 1, progress.value.total),
      total: progress.value.total,
    })
  }
  const n = parsed.value.pages.length
  return n === 1 ? t('snappy.actions.downloadOne') : t('snappy.actions.downloadZip', { n })
})

const thumbStyle = (index: number) => {
  const size = sizes.value[index]
  return { aspectRatio: size ? `${size.width} / ${size.height}` : '1 / 1.414' }
}

const revokeThumbs = () => {
  for (const url of thumbs.value) if (url) URL.revokeObjectURL(url)
}

const loadThumbnails = async (pdf: PDFDocumentProxy) => {
  const token = ++thumbToken
  for (let n = 1; n <= pdf.numPages; n++) {
    try {
      const { blob, width, height } = await renderThumbnail(pdf, n)
      if (token !== thumbToken) return
      thumbs.value[n - 1] = URL.createObjectURL(blob)
      sizes.value[n - 1] = { width, height }
    } catch {
      // A page that fails here keeps its placeholder; exporting it
      // reports the error.
      if (token !== thumbToken) return
    }
  }
}

const clear = () => {
  thumbToken++
  cancelRequested = true
  void source.value?.pdf.destroy()
  revokeThumbs()
  source.value = null
  thumbs.value = []
  sizes.value = []
  rangesInput.value = ''
  errorMessage.value = null
}

const loadFile = async (file: File) => {
  errorMessage.value = null
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    errorMessage.value = t('snappy.errors.notPdf', { name: file.name })
    return
  }
  isOpening.value = true
  try {
    const pdf = await openPdf(await file.arrayBuffer())
    source.value = { file, pdf }
    thumbs.value = Array.from({ length: pdf.numPages }, () => null)
    sizes.value = Array.from({ length: pdf.numPages }, () => null)
    rangesInput.value = formatRanges(Array.from({ length: pdf.numPages }, (_, i) => i + 1))
    void loadThumbnails(pdf)
  } catch (err) {
    errorMessage.value =
      (err as Error).message === 'PASSWORD'
        ? t('snappy.errors.password')
        : t('snappy.errors.invalidPdf', { name: file.name })
  } finally {
    isOpening.value = false
  }
}

const onDrop = (event: DragEvent) => {
  isDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) loadFile(file)
}

const onSelect = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (file) loadFile(file)
  target.value = ''
}

const toggle = (page: number) => {
  const next = new Set(selected.value)
  if (next.has(page)) next.delete(page)
  else next.add(page)
  rangesInput.value = formatRanges([...next].sort((a, b) => a - b))
}

const selectAll = () => {
  rangesInput.value = formatRanges(Array.from({ length: pageCount.value }, (_, i) => i + 1))
}

const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const showError = (err: unknown) => {
  const msg = (err as Error).message
  if (msg === 'ENCODE_FAILED') errorMessage.value = t('snappy.errors.encode')
  else if (msg === 'ZIP_TOO_LARGE') errorMessage.value = t('snappy.errors.tooLarge')
  else errorMessage.value = t('snappy.errors.generic')
}

/** Render `pages` one by one; a single page is saved as-is, more as a ZIP. */
const exportPages = async (pages: number[]) => {
  const s = source.value
  if (!s || pages.length === 0 || isProcessing.value) return
  isProcessing.value = true
  isCancelling.value = false
  cancelRequested = false
  errorMessage.value = null
  progress.value = { done: 0, total: pages.length }
  const base = s.file.name.replace(/\.pdf$/i, '')
  const settings = { dpi: dpi.value, format: format.value, quality: quality.value / 100 }
  try {
    const entries: SnappyZipEntry[] = []
    for (const n of pages) {
      if (cancelRequested) return
      const blob = await renderPage(s.pdf, n, settings.dpi, settings.format, settings.quality)
      const name = fileName(base, n, s.pdf.numPages, settings.format)
      if (pages.length === 1) {
        save(blob, name)
        return
      }
      entries.push(await zipEntry(name, blob))
      progress.value = { ...progress.value, done: progress.value.done + 1 }
    }
    if (!cancelRequested) save(buildZip(entries), `${base}-images.zip`)
  } catch (err) {
    if (!cancelRequested) showError(err)
  } finally {
    isProcessing.value = false
    isCancelling.value = false
  }
}

const cancel = () => {
  cancelRequested = true
  isCancelling.value = true
}

onMounted(() => {
  webpSupported.value = canEncode('webp')
})

onBeforeUnmount(clear)
</script>

<template>
  <div class="snappy">
    <div
      v-if="!source"
      class="dropzone"
      :class="{ active: isDragging }"
      @dragover.prevent="isDragging = true"
      @dragleave.prevent="isDragging = false"
      @drop.prevent="onDrop"
      @click="!isOpening && fileInput?.click()"
    >
      <p>{{ isOpening ? t('snappy.actions.opening') : t('snappy.dropzone') }}</p>
      <p class="hint">{{ t('snappy.dropzoneHint') }}</p>
      <input
        ref="fileInput"
        type="file"
        accept="application/pdf,.pdf"
        hidden
        @change="onSelect"
      />
    </div>

    <template v-else>
      <div class="card">
        <header class="file-header">
          <div class="meta">
            <span class="name" :title="source.file.name">{{ source.file.name }}</span>
            <span class="sub">{{ subtitle }}</span>
          </div>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="isProcessing"
            @click="clear"
          >
            {{ t('snappy.actions.change') }}
          </button>
        </header>
      </div>

      <div class="card">
        <h2 class="step">{{ t('snappy.output.title') }}</h2>
        <div class="row">
          <label class="field grow">
            <span>{{ t('snappy.output.format') }}</span>
            <select v-model="format" :disabled="isProcessing">
              <option
                v-for="f in SNAPPY_FORMATS"
                :key="f"
                :value="f"
                :disabled="f === 'webp' && !webpSupported"
              >
                {{ t(`snappy.formats.${f}`) }}
              </option>
            </select>
          </label>
          <label class="field grow">
            <span>{{ t('snappy.output.resolution') }}</span>
            <select v-model.number="dpi" :disabled="isProcessing">
              <option v-for="d in SNAPPY_DPIS" :key="d" :value="d">
                {{ t('snappy.output.dpi', { dpi: d }) }}
              </option>
            </select>
          </label>
          <label v-if="lossy" class="field grow">
            <span>{{ t('snappy.output.quality') }} ({{ quality }})</span>
            <input
              v-model.number="quality"
              type="range"
              min="10"
              max="100"
              :disabled="isProcessing"
            />
          </label>
        </div>
        <p class="hint">{{ t('snappy.output.dpiHint') }}</p>
        <p v-if="!webpSupported" class="hint">{{ t('snappy.output.noWebp') }}</p>
        <p v-if="sampleSize" class="hint">
          {{
            t('snappy.output.size', {
              page: sampleSize.page,
              width: sampleSize.width,
              height: sampleSize.height,
            })
          }}
        </p>
        <p v-if="anyCapped" class="warn">{{ t('snappy.output.capped') }}</p>
      </div>

      <div class="card">
        <h2 class="step">{{ t('snappy.pagesStep.title') }}</h2>
        <label class="field">
          <span>{{ t('snappy.pagesStep.ranges') }}</span>
          <input
            v-model="rangesInput"
            class="ranges"
            type="text"
            :placeholder="t('snappy.pagesStep.placeholder')"
            :disabled="isProcessing"
          />
        </label>
        <p class="hint">{{ t('snappy.pagesStep.hint') }}</p>
        <p v-if="parsed.invalidTokens.length" class="warn">
          {{ t('snappy.errors.invalidTokens', { tokens: parsed.invalidTokens.join(', ') }) }}
        </p>
        <p v-if="parsed.outOfRange.length" class="warn">
          {{
            t('snappy.errors.outOfRange', {
              tokens: parsed.outOfRange.join(', '),
              max: pageCount,
            })
          }}
        </p>

        <div class="toolbar">
          <span class="count">
            {{ t('snappy.pagesStep.selected', { n: parsed.pages.length, total: pageCount }) }}
          </span>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="isProcessing || parsed.pages.length === pageCount"
            @click="selectAll"
          >
            {{ t('snappy.pagesStep.all') }}
          </button>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="isProcessing || parsed.pages.length === 0"
            @click="rangesInput = ''"
          >
            {{ t('snappy.pagesStep.none') }}
          </button>
        </div>

        <div class="grid-scroll">
          <ul class="grid">
            <li
              v-for="(url, i) in thumbs"
              :key="i"
              class="thumb"
              :class="{ selected: selected.has(i + 1) }"
            >
              <button
                class="thumb-toggle"
                type="button"
                :aria-pressed="selected.has(i + 1)"
                :title="t('snappy.pagesStep.toggle', { page: i + 1 })"
                :disabled="isProcessing"
                @click="toggle(i + 1)"
              >
                <span class="thumb-frame" :style="thumbStyle(i)">
                  <img v-if="url" :src="url" alt="" />
                </span>
                <span class="thumb-label">
                  <span class="check" aria-hidden="true">✓</span>
                  {{ i + 1 }}
                </span>
              </button>
              <button
                class="thumb-download"
                type="button"
                :title="t('snappy.pagesStep.downloadPage', { page: i + 1 })"
                :aria-label="t('snappy.pagesStep.downloadPage', { page: i + 1 })"
                :disabled="isProcessing"
                @click="exportPages([i + 1])"
              >
                ↓
              </button>
            </li>
          </ul>
        </div>
      </div>

      <div class="card">
        <div v-if="isProcessing && progress.total > 1" class="progress">
          <progress :value="progress.done" :max="progress.total" />
        </div>
        <div class="actions">
          <button
            v-if="isProcessing && progress.total > 1"
            class="btn btn-ghost"
            type="button"
            :disabled="isCancelling"
            @click="cancel"
          >
            {{ t('snappy.actions.cancel') }}
          </button>
          <button
            class="btn"
            type="button"
            :disabled="isProcessing || parsed.pages.length === 0"
            @click="exportPages(parsed.pages)"
          >
            {{ downloadLabel }}
          </button>
        </div>
      </div>
    </template>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
.snappy {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.dropzone {
  border: 2px dashed var(--border);
  border-radius: var(--radius);
  padding: 2rem 1rem;
  text-align: center;
  cursor: pointer;
  color: var(--muted);
  transition: background 0.15s, border-color 0.15s;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.dropzone.active,
.dropzone:hover {
  background: var(--surface);
  border-color: var(--accent, #888);
}
.dropzone p {
  margin: 0;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.step {
  margin: 0;
  font-size: 1rem;
}
.hint {
  margin: 0;
  font-size: 0.85rem;
  color: var(--muted);
}
.warn {
  margin: 0;
  font-size: 0.85rem;
  color: #b58300;
}
.file-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}
.meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  font-size: 0.78rem;
  color: var(--muted);
}
.row {
  display: flex;
  gap: 0.85rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.field.grow {
  flex: 1 1 160px;
}
.field input[type='range'] {
  accent-color: var(--accent);
}
.field select {
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.ranges {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  min-width: 0;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.count {
  flex: 1;
  font-size: 0.85rem;
  color: var(--muted);
}
.grid-scroll {
  max-height: 34rem;
  overflow-y: auto;
  background: var(--bg);
  border-radius: var(--radius);
  padding: 0.75rem;
}
.grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 0.75rem;
}
.thumb {
  position: relative;
}
.thumb-toggle {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  width: 100%;
  padding: 0.4rem;
  border: 2px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  font: inherit;
  color: var(--muted);
  cursor: pointer;
}
.thumb-toggle:disabled {
  cursor: default;
}
.thumb.selected .thumb-toggle {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--ink);
}
.thumb-frame {
  display: block;
  width: 100%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
  opacity: 0.55;
  transition: opacity 0.15s;
}
.thumb.selected .thumb-frame {
  opacity: 1;
}
.thumb-frame img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.thumb-label {
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}
.check {
  visibility: hidden;
  color: var(--accent);
  font-weight: 700;
}
.thumb.selected .check {
  visibility: visible;
}
.thumb-download {
  position: absolute;
  top: 0.65rem;
  right: 0.65rem;
  width: 1.9rem;
  height: 1.9rem;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--surface);
  color: var(--accent);
  font: inherit;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15);
}
.thumb-download:hover:not(:disabled) {
  border-color: var(--accent);
}
.thumb-download:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.progress progress {
  width: 100%;
  accent-color: var(--accent);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.error {
  color: #b53a1f;
  margin: 0;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
