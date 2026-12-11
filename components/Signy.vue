<script setup lang="ts">
/**
 * Signy.vue
 *
 * A notice that this is a visual signature, not a certified one; a PDF
 * dropzone; a signature builder with three sources (a drawing pad with
 * ink color, pen width, undo and clear; a typed name in system
 * handwriting fonts; an uploaded image with optional white-background
 * removal); and a page preview where signatures and date stamps are
 * added, dragged, resized from a corner handle, nudged with the arrow
 * keys and copied to every page. Download stamps them with
 * `useSigny.signPdf`.
 *
 * Each Add snapshots the current signature into a PNG, so one document
 * can carry initials on every page and a full signature on the last.
 * Adding an unchanged signature again reuses its image, which the PDF
 * then embeds only once.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { SignyBox, SignyFont, SignyGeometry, SignyMode, SignyStroke } from '~/composables/useSigny'
import { SIGNY_FONTS, SIGNY_MODES, SIGNY_PAD_HEIGHT, SIGNY_PAD_WIDTH } from '~/composables/useSigny'

const { t, locale } = useI18n()
const {
  displaySize,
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
} = useSigny()

interface StampImage {
  id: number
  blob: Blob
  url: string
  /** Width over height. */
  aspect: number
}

interface Placement extends SignyBox {
  id: number
  /** 0-based page index. */
  page: number
  image: StampImage
}

/** The pad canvas has twice the pad's logical resolution, for HiDPI screens. */
const PAD_SCALE = 2
/** Default signature box in display units (about 5.6 × 2.1 cm). */
const SIGNATURE_BOX = { w: 160, h: 60 }
/** Default date height in display units, about one line of 11 pt text. */
const DATE_HEIGHT = 14
/** No stamp can be resized below this height, in display units. */
const MIN_HEIGHT = 6
/** Pointer moves shorter than this, in pad units, add no point. */
const MIN_STEP = 0.75
const INKS = [
  { color: '#1f3a93', key: 'blue' },
  { color: '#111111', key: 'black' },
]

// shallowRef: pdf.js objects use private class fields, which throw when
// accessed through Vue's deep reactive proxies.
const source = shallowRef<{ file: File; pdf: PDFDocumentProxy } | null>(null)
const preview = shallowRef<{ canvas: HTMLCanvasElement; index: number } | null>(null)
/** pdf.js geometry of every page seen so far; set before `preview` changes. */
const geometries = new Map<number, SignyGeometry>()
const pageIndex = ref(0)
const placements = ref<Placement[]>([])
const selectedId = ref<number | null>(null)

const mode = ref<SignyMode>('draw')
const ink = ref(INKS[0].color)
const penWidth = ref(2.5)
/** Plain array: pointer moves append points far faster than Vue could track. */
const strokes: SignyStroke[] = []
const strokeCount = ref(0)
const drawVersion = ref(0)

const typedName = ref('')
const typedFont = ref<SignyFont>('script')

const upload = shallowRef<{ name: string; bitmap: ImageBitmap; version: number } | null>(null)
const removeWhite = ref(true)
const strength = ref(30)
/** The processed upload shown in the preview, reused when it's added. */
const uploadImage = shallowRef<HTMLCanvasElement | null>(null)

const formatToday = (loc: string) => {
  try {
    return new Intl.DateTimeFormat(loc, { dateStyle: 'long' }).format(new Date())
  } catch {
    return new Date().toLocaleDateString()
  }
}
const dateText = ref(formatToday(locale.value))

const isDragging = ref(false)
const isOpening = ref(false)
const isProcessing = ref(false)
const isCopying = ref(false)
const errorMessage = ref<string | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const uploadInput = ref<HTMLInputElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const wrapRef = ref<HTMLElement | null>(null)
const padRef = ref<HTMLCanvasElement | null>(null)
const typedRef = ref<HTMLCanvasElement | null>(null)
const uploadRef = ref<HTMLCanvasElement | null>(null)

let renderToken = 0
let nextId = 0
let padFrame = 0
let currentStroke: SignyStroke | null = null
let drag: {
  id: number
  kind: 'move' | 'resize'
  startX: number
  startY: number
  box: SignyBox
  unitsPerPx: number
} | null = null
/** Snapshots by signature state, so re-adding the same one shares its PNG. */
const imageCache = new Map<string, StampImage>()

const pageCount = computed(() => source.value?.pdf.numPages ?? 0)
const pageSize = computed(() => {
  const p = preview.value
  const g = p ? geometries.get(p.index) : undefined
  return g ? displaySize(g) : null
})
const pagePlacements = computed(() =>
  placements.value.filter((p) => p.page === preview.value?.index),
)
const selected = computed(() => placements.value.find((p) => p.id === selectedId.value) ?? null)

const signatureKey = computed(() => {
  if (mode.value === 'draw') return `draw:${drawVersion.value}`
  if (mode.value === 'type') return `type:${typedFont.value}:${ink.value}:${typedName.value.trim()}`
  return `upload:${upload.value?.version}:${removeWhite.value}:${strength.value}`
})

const canAddSignature = computed(() => {
  if (mode.value === 'draw') return strokeCount.value > 0
  if (mode.value === 'type') return typedName.value.trim().length > 0
  return uploadImage.value !== null
})

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const subtitle = computed(() => {
  const s = source.value
  return s ? `${t('signy.pages', { n: s.pdf.numPages })} · ${formatBytes(s.file.size)}` : ''
})

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

/** Shrink `box` to fit the page if needed (keeping its aspect), then keep it inside. */
const fitInPage = (box: SignyBox, size: { width: number; height: number }): SignyBox => {
  const k = Math.min(1, size.width / box.w, size.height / box.h)
  const w = box.w * k
  const h = box.h * k
  return { x: clamp(box.x, 0, size.width - w), y: clamp(box.y, 0, size.height - h), w, h }
}

const stampStyle = (p: Placement) => {
  const size = pageSize.value
  if (!size) return {}
  return {
    left: `${(p.x / size.width) * 100}%`,
    top: `${(p.y / size.height) * 100}%`,
    width: `${(p.w / size.width) * 100}%`,
    height: `${(p.h / size.height) * 100}%`,
  }
}

// --- Signature sources

const schedulePad = () => {
  if (padFrame) return
  padFrame = requestAnimationFrame(() => {
    padFrame = 0
    if (padRef.value) drawPad(padRef.value, strokes, PAD_SCALE)
  })
}

const padPoint = (e: PointerEvent) => {
  const r = padRef.value!.getBoundingClientRect()
  return {
    x: ((e.clientX - r.left) / r.width) * SIGNY_PAD_WIDTH,
    y: ((e.clientY - r.top) / r.height) * SIGNY_PAD_HEIGHT,
  }
}

const onPadDown = (e: PointerEvent) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  padRef.value!.setPointerCapture(e.pointerId)
  currentStroke = { color: ink.value, width: penWidth.value, points: [padPoint(e)] }
  strokes.push(currentStroke)
  schedulePad()
}

const onPadMove = (e: PointerEvent) => {
  if (!currentStroke) return
  // Coalesced events carry the samples the browser merged since the last
  // frame; without them fast strokes turn into polygons.
  const coalesced = e.getCoalescedEvents?.() ?? []
  for (const ev of coalesced.length ? coalesced : [e]) {
    const p = padPoint(ev)
    const last = currentStroke.points[currentStroke.points.length - 1]
    if (Math.hypot(p.x - last.x, p.y - last.y) >= MIN_STEP) currentStroke.points.push(p)
  }
  schedulePad()
}

const onPadUp = () => {
  if (!currentStroke) return
  currentStroke = null
  strokeCount.value = strokes.length
  drawVersion.value++
}

const undoStroke = () => {
  strokes.pop()
  strokeCount.value = strokes.length
  drawVersion.value++
  schedulePad()
}

const clearPad = () => {
  strokes.length = 0
  strokeCount.value = 0
  drawVersion.value++
  schedulePad()
}

/** Show `image` in `target` at its own resolution; CSS scales it down. */
const showCanvas = (target: HTMLCanvasElement | null, image: HTMLCanvasElement | null) => {
  if (!target) return
  target.width = image?.width ?? 1
  target.height = image?.height ?? 1
  const ctx = target.getContext('2d')
  if (ctx && image) ctx.drawImage(image, 0, 0)
}

const onUploadSelect = async (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  errorMessage.value = null
  try {
    const bitmap = await createImageBitmap(file)
    upload.value?.bitmap.close()
    upload.value = { name: file.name, bitmap, version: ++nextId }
  } catch {
    errorMessage.value = t('signy.errors.image', { name: file.name })
  }
}

// --- Page preview

const loadPreview = async (index: number) => {
  const s = source.value
  if (!s) return
  // Page flips can overlap; only the latest one may land.
  const token = ++renderToken
  const { canvas, geometry } = await renderPreview(s.pdf, index + 1)
  if (token !== renderToken) return
  geometries.set(index, geometry)
  preview.value = { canvas, index }
}

const goTo = async (index: number) => {
  if (index < 0 || index >= pageCount.value) return
  pageIndex.value = index
  deselect()
  try {
    await loadPreview(index)
  } catch {
    errorMessage.value = t('signy.errors.generic')
  }
}

const reset = () => {
  void source.value?.pdf.destroy()
  renderToken++
  drag = null
  source.value = null
  preview.value = null
  geometries.clear()
  placements.value = []
  selectedId.value = null
  pageIndex.value = 0
  errorMessage.value = null
}

const loadFile = async (file: File) => {
  errorMessage.value = null
  if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
    errorMessage.value = t('signy.errors.notPdf', { name: file.name })
    return
  }
  isOpening.value = true
  try {
    source.value = { file, pdf: await openPdf(await file.arrayBuffer()) }
    await loadPreview(0)
  } catch (err) {
    reset()
    const msg = (err as Error).message
    if (msg === 'PASSWORD') errorMessage.value = t('signy.errors.password')
    else if (msg === 'ENCRYPTED') errorMessage.value = t('signy.errors.encrypted')
    else errorMessage.value = t('signy.errors.invalidPdf', { name: file.name })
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

// --- Placing

const snapshot = async (key: string, render: () => HTMLCanvasElement | null) => {
  const cached = imageCache.get(key)
  if (cached) return cached
  const canvas = render()
  if (!canvas) return null
  const blob = await toPng(canvas)
  const image = markRaw({
    id: ++nextId,
    blob,
    url: URL.createObjectURL(blob),
    aspect: canvas.width / canvas.height,
  })
  imageCache.set(key, image)
  return image
}

/** Focus follows selection, so the arrow keys and Delete act on what's highlighted. */
const focusStamp = async (id: number) => {
  await nextTick()
  wrapRef.value?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus({ preventScroll: true })
}

const deselect = () => {
  selectedId.value = null
  if ((document.activeElement as HTMLElement | null)?.classList.contains('stamp')) {
    ;(document.activeElement as HTMLElement).blur()
  }
}

const place = (image: StampImage, box: SignyBox) => {
  const page = preview.value?.index
  const size = pageSize.value
  if (page === undefined || !size) return
  const placement = { ...fitInPage(box, size), id: ++nextId, page, image }
  placements.value.push(placement)
  selectedId.value = placement.id
  void focusStamp(placement.id)
}

const addSignature = async () => {
  const size = pageSize.value
  if (!size || !canAddSignature.value) return
  errorMessage.value = null
  try {
    const image = await snapshot(signatureKey.value, () => {
      if (mode.value === 'draw') return renderDrawn(strokes)
      if (mode.value === 'type') return renderTyped(typedName.value, typedFont.value, ink.value)
      return uploadImage.value
    })
    if (!image) return
    const w = Math.min(SIGNATURE_BOX.w, SIGNATURE_BOX.h * image.aspect, size.width * 0.5)
    const h = w / image.aspect
    place(image, { x: (size.width - w) / 2, y: (size.height - h) / 2, w, h })
  } catch {
    errorMessage.value = t('signy.errors.generic')
  }
}

const addDate = async () => {
  const size = pageSize.value
  const text = dateText.value.trim()
  if (!size || !text) return
  errorMessage.value = null
  try {
    const image = await snapshot(`date:${ink.value}:${text}`, () => renderDate(text, ink.value))
    if (!image) return
    const h = DATE_HEIGHT
    const w = h * image.aspect
    // Right under the selected stamp, when there's one on this page.
    const anchor = selected.value?.page === preview.value?.index ? selected.value : null
    place(
      image,
      anchor
        ? { x: anchor.x, y: anchor.y + anchor.h + 2, w, h }
        : { x: (size.width - w) / 2, y: (size.height - h) / 2, w, h },
    )
  } catch {
    errorMessage.value = t('signy.errors.generic')
  }
}

const removeStamp = (id: number) => {
  placements.value = placements.value.filter((p) => p.id !== id)
  if (selectedId.value === id) selectedId.value = null
}

/** Same spot on every other page; pages that already have it there are skipped. */
const copyToAllPages = async () => {
  const s = source.value
  const sel = selected.value
  if (!s || !sel || isCopying.value) return
  isCopying.value = true
  errorMessage.value = null
  try {
    for (let i = 0; i < s.pdf.numPages; i++) {
      if (i === sel.page) continue
      const exists = placements.value.some(
        (p) => p.page === i && p.image === sel.image && Math.abs(p.x - sel.x) < 1 && Math.abs(p.y - sel.y) < 1,
      )
      if (exists) continue
      let g = geometries.get(i)
      if (!g) {
        g = await pageGeometry(s.pdf, i + 1)
        geometries.set(i, g)
      }
      const box = fitInPage({ x: sel.x, y: sel.y, w: sel.w, h: sel.h }, displaySize(g))
      placements.value.push({ ...box, id: ++nextId, page: i, image: sel.image })
    }
  } catch {
    errorMessage.value = t('signy.errors.generic')
  } finally {
    isCopying.value = false
  }
}

const startDrag = (e: PointerEvent, p: Placement, kind: 'move' | 'resize') => {
  if (isProcessing.value || (e.pointerType === 'mouse' && e.button !== 0)) return
  const rect = wrapRef.value?.getBoundingClientRect()
  const size = pageSize.value
  if (!rect || !size) return
  const target = e.currentTarget as HTMLElement
  target.setPointerCapture(e.pointerId)
  // Focused, the stamp takes the arrow keys and Delete.
  target.closest<HTMLElement>('.stamp')?.focus({ preventScroll: true })
  selectedId.value = p.id
  drag = {
    id: p.id,
    kind,
    startX: e.clientX,
    startY: e.clientY,
    box: { x: p.x, y: p.y, w: p.w, h: p.h },
    unitsPerPx: size.width / rect.width,
  }
}

const onDragMove = (e: PointerEvent) => {
  const size = pageSize.value
  if (!drag || !size) return
  const p = placements.value.find((x) => x.id === drag!.id)
  if (!p) return
  const dx = (e.clientX - drag.startX) * drag.unitsPerPx
  const dy = (e.clientY - drag.startY) * drag.unitsPerPx
  const { box } = drag
  if (drag.kind === 'move') {
    p.x = clamp(box.x + dx, 0, size.width - p.w)
    p.y = clamp(box.y + dy, 0, size.height - p.h)
    return
  }
  // Aspect stays locked; whichever axis moved more drives the size.
  const aspect = p.image.aspect
  const grow = Math.abs(dx) > Math.abs(dy * aspect) ? dx : dy * aspect
  const maxW = Math.min(size.width - box.x, (size.height - box.y) * aspect)
  p.w = clamp(box.w + grow, Math.min(maxW, MIN_HEIGHT * aspect), maxW)
  p.h = p.w / aspect
}

const endDrag = () => {
  drag = null
}

const onStampKey = (e: KeyboardEvent, p: Placement) => {
  const size = pageSize.value
  if (!size) return
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    removeStamp(p.id)
    return
  }
  const step = e.shiftKey ? 10 : 1
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  }
  const move = moves[e.key]
  if (!move) return
  e.preventDefault()
  p.x = clamp(p.x + move[0], 0, size.width - p.w)
  p.y = clamp(p.y + move[1], 0, size.height - p.h)
}

// --- Export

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

const download = async () => {
  const s = source.value
  if (!s || placements.value.length === 0 || isProcessing.value) return
  isProcessing.value = true
  errorMessage.value = null
  try {
    const stamps = placements.value.map((p) => ({
      page: p.page,
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
      image: p.image.id,
      geometry: geometries.get(p.page)!,
    }))
    const images = new Map(placements.value.map((p) => [p.image.id, p.image.blob]))
    const bytes = await signPdf(await s.file.arrayBuffer(), stamps, images)
    const base = s.file.name.replace(/\.pdf$/i, '')
    save(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${base}-signed.pdf`)
  } catch (err) {
    errorMessage.value =
      (err as Error).message === 'ENCRYPTED' ? t('signy.errors.encrypted') : t('signy.errors.generic')
  } finally {
    isProcessing.value = false
  }
}

// --- Watchers

watch(
  preview,
  (p) => {
    const target = canvasRef.value
    if (!p || !target) return
    target.width = p.canvas.width
    target.height = p.canvas.height
    target.getContext('2d')?.drawImage(p.canvas, 0, 0)
  },
  { flush: 'post' },
)

watch(
  [typedName, typedFont, ink, typedRef],
  () => showCanvas(typedRef.value, renderTyped(typedName.value, typedFont.value, ink.value)),
  { flush: 'post' },
)

watch(
  [upload, removeWhite, strength],
  () => {
    const u = upload.value
    uploadImage.value = u ? renderUpload(u.bitmap, removeWhite.value, strength.value) : null
  },
)

watch([uploadImage, uploadRef], () => showCanvas(uploadRef.value, uploadImage.value), {
  flush: 'post',
})

// The pad only exists while a PDF is open, so after Change file it mounts
// blank; repaint the strokes kept from before.
watch(padRef, schedulePad, { flush: 'post' })

watch(locale, (next, prev) => {
  if (dateText.value === formatToday(prev)) dateText.value = formatToday(next)
})

onBeforeUnmount(() => {
  reset()
  cancelAnimationFrame(padFrame)
  upload.value?.bitmap.close()
  for (const image of imageCache.values()) URL.revokeObjectURL(image.url)
})
</script>

<template>
  <div class="signy">
    <p class="notice">{{ t('signy.notice') }}</p>

    <div
      v-if="!source"
      class="dropzone"
      :class="{ active: isDragging }"
      @dragover.prevent="isDragging = true"
      @dragleave.prevent="isDragging = false"
      @drop.prevent="onDrop"
      @click="!isOpening && fileInput?.click()"
    >
      <p>{{ isOpening ? t('signy.actions.opening') : t('signy.dropzone') }}</p>
      <p class="hint">{{ t('signy.dropzoneHint') }}</p>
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
            @click="reset"
          >
            {{ t('signy.actions.change') }}
          </button>
        </header>
      </div>

      <div class="card">
        <h2 class="step">{{ t('signy.signature.title') }}</h2>

        <div class="tabs" role="tablist">
          <button
            v-for="m in SIGNY_MODES"
            :key="m"
            class="tab"
            :class="{ active: mode === m }"
            type="button"
            role="tab"
            :aria-selected="mode === m"
            @click="mode = m"
          >
            {{ t(`signy.signature.modes.${m}`) }}
          </button>
        </div>

        <div class="ink-row">
          <span class="ink-label">{{ t('signy.signature.ink') }}</span>
          <button
            v-for="c in INKS"
            :key="c.color"
            class="swatch"
            :class="{ active: ink === c.color }"
            type="button"
            :style="{ background: c.color }"
            :aria-pressed="ink === c.color"
            :aria-label="t(`signy.signature.inks.${c.key}`)"
            :title="t(`signy.signature.inks.${c.key}`)"
            @click="ink = c.color"
          />
          <input
            v-model="ink"
            type="color"
            class="color-input"
            :aria-label="t('signy.signature.inks.custom')"
            :title="t('signy.signature.inks.custom')"
          />
        </div>

        <div v-show="mode === 'draw'" class="panel">
          <div class="pad-wrap">
            <canvas
              ref="padRef"
              class="pad"
              :width="SIGNY_PAD_WIDTH * PAD_SCALE"
              :height="SIGNY_PAD_HEIGHT * PAD_SCALE"
              role="img"
              :aria-label="t('signy.signature.padLabel')"
              @pointerdown="onPadDown"
              @pointermove="onPadMove"
              @pointerup="onPadUp"
              @pointercancel="onPadUp"
            />
            <span class="baseline" aria-hidden="true" />
          </div>
          <p class="hint">{{ t('signy.signature.padHint') }}</p>
          <div class="row">
            <label class="field grow">
              <span>{{ t('signy.signature.width') }} ({{ penWidth }})</span>
              <input v-model.number="penWidth" type="range" min="1" max="8" step="0.5" />
            </label>
            <div class="buttons">
              <button
                class="btn btn-ghost btn-sm"
                type="button"
                :disabled="strokeCount === 0"
                @click="undoStroke"
              >
                {{ t('signy.signature.undo') }}
              </button>
              <button
                class="btn btn-ghost btn-sm"
                type="button"
                :disabled="strokeCount === 0"
                @click="clearPad"
              >
                {{ t('signy.signature.clear') }}
              </button>
            </div>
          </div>
        </div>

        <div v-show="mode === 'type'" class="panel">
          <div class="row">
            <label class="field grow wide">
              <span>{{ t('signy.signature.name') }}</span>
              <input
                v-model="typedName"
                type="text"
                maxlength="60"
                autocomplete="name"
                :placeholder="t('signy.signature.namePlaceholder')"
              />
            </label>
            <label class="field grow">
              <span>{{ t('signy.signature.style') }}</span>
              <select v-model="typedFont">
                <option v-for="f in SIGNY_FONTS" :key="f" :value="f">
                  {{ t(`signy.signature.styles.${f}`) }}
                </option>
              </select>
            </label>
          </div>
          <div class="sample">
            <canvas v-show="typedName.trim()" ref="typedRef" class="sample-canvas" />
          </div>
          <p class="hint">{{ t('signy.signature.typeHint') }}</p>
        </div>

        <div v-show="mode === 'upload'" class="panel">
          <div class="row">
            <button class="btn btn-ghost btn-sm" type="button" @click="uploadInput?.click()">
              {{ upload ? t('signy.signature.uploadAgain') : t('signy.signature.upload') }}
            </button>
            <span v-if="upload" class="file-name" :title="upload.name">{{ upload.name }}</span>
            <input ref="uploadInput" type="file" accept="image/*" hidden @change="onUploadSelect" />
          </div>
          <p class="hint">{{ t('signy.signature.uploadHint') }}</p>
          <template v-if="upload">
            <div class="row">
              <label class="check">
                <input v-model="removeWhite" type="checkbox" />
                <span>{{ t('signy.signature.removeWhite') }}</span>
              </label>
              <label v-if="removeWhite" class="field grow">
                <span>{{ t('signy.signature.strength') }} ({{ strength }})</span>
                <input v-model.lazy.number="strength" type="range" min="1" max="90" />
              </label>
            </div>
            <div class="sample checker">
              <canvas v-show="uploadImage" ref="uploadRef" class="sample-canvas" />
            </div>
            <p v-if="!uploadImage" class="warn">{{ t('signy.signature.uploadEmpty') }}</p>
          </template>
        </div>
      </div>

      <div class="card">
        <h2 class="step">{{ t('signy.place.title') }}</h2>
        <p class="hint">{{ t('signy.place.hint') }}</p>

        <div class="row">
          <button
            class="btn btn-sm"
            type="button"
            :disabled="!canAddSignature || !pageSize || isProcessing"
            @click="addSignature"
          >
            {{ t('signy.place.addSignature') }}
          </button>
          <div class="date-group">
            <input
              v-model="dateText"
              class="date-input"
              type="text"
              maxlength="60"
              :aria-label="t('signy.place.date')"
              :title="t('signy.place.date')"
            />
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="!dateText.trim() || !pageSize || isProcessing"
              @click="addDate"
            >
              {{ t('signy.place.addDate') }}
            </button>
          </div>
        </div>
        <p v-if="!canAddSignature" class="hint">{{ t('signy.place.needSignature') }}</p>

        <div class="preview-area">
          <div
            ref="wrapRef"
            class="canvas-wrap"
            @pointermove="onDragMove"
            @pointerup="endDrag"
            @pointercancel="endDrag"
          >
            <canvas ref="canvasRef" class="preview" @pointerdown="deselect" />
            <div
              v-for="p in pagePlacements"
              :key="p.id"
              :data-id="p.id"
              class="stamp"
              :class="{ selected: p.id === selectedId }"
              :style="stampStyle(p)"
              tabindex="0"
              :aria-label="t('signy.place.stamp')"
              @pointerdown="startDrag($event, p, 'move')"
              @keydown="onStampKey($event, p)"
              @focus="selectedId = p.id"
            >
              <img :src="p.image.url" alt="" draggable="false" />
              <span
                v-if="p.id === selectedId"
                class="handle"
                :title="t('signy.place.resize')"
                @pointerdown.stop="startDrag($event, p, 'resize')"
              />
            </div>
          </div>
        </div>

        <div v-if="pageCount > 1" class="pager">
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :aria-label="t('signy.prevPage')"
            :disabled="pageIndex === 0"
            @click="goTo(pageIndex - 1)"
          >
            ‹
          </button>
          <span>{{ t('signy.pageOf', { page: pageIndex + 1, total: pageCount }) }}</span>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :aria-label="t('signy.nextPage')"
            :disabled="pageIndex >= pageCount - 1"
            @click="goTo(pageIndex + 1)"
          >
            ›
          </button>
        </div>

        <div class="toolbar">
          <span class="count">{{ t('signy.place.count', { n: placements.length }) }}</span>
          <button
            v-if="pageCount > 1"
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="!selected || isCopying || isProcessing"
            @click="copyToAllPages"
          >
            {{ t('signy.place.copyAll') }}
          </button>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="!selected || isProcessing"
            @click="selected && removeStamp(selected.id)"
          >
            {{ t('signy.place.remove') }}
          </button>
        </div>
      </div>

      <div class="card">
        <p class="hint">{{ t('signy.export.note') }}</p>
        <div class="actions">
          <button
            class="btn"
            type="button"
            :disabled="isProcessing || placements.length === 0"
            @click="download"
          >
            {{ isProcessing ? t('signy.export.processing') : t('signy.export.download') }}
          </button>
        </div>
      </div>
    </template>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
.signy {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.notice {
  margin: 0;
  padding: 0.75rem 1rem;
  border-left: 4px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent-soft);
  font-size: 0.88rem;
  line-height: 1.5;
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
.tabs {
  display: inline-flex;
  align-self: flex-start;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}
.tab {
  border: 0;
  background: var(--bg);
  color: var(--ink);
  font: inherit;
  font-size: 0.9rem;
  padding: 0.45rem 1rem;
  cursor: pointer;
}
.tab + .tab {
  border-left: 1px solid var(--border);
}
.tab.active {
  background: var(--accent);
  color: #fff;
  font-weight: 600;
}
.panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.ink-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.9rem;
}
.ink-label {
  margin-right: 0.25rem;
}
.swatch {
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 50%;
  border: 2px solid var(--surface);
  box-shadow: 0 0 0 1px var(--border);
  cursor: pointer;
  padding: 0;
}
.swatch.active {
  box-shadow: 0 0 0 2px var(--accent);
}
.color-input {
  height: 2rem;
  width: 2.75rem;
  padding: 0.15rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  cursor: pointer;
}
.pad-wrap {
  position: relative;
  line-height: 0;
}
.pad {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 1;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: crosshair;
  touch-action: none;
}
.baseline {
  position: absolute;
  left: 6%;
  right: 6%;
  top: 72%;
  border-top: 1px dashed #c9c2b6;
  pointer-events: none;
}
.row {
  display: flex;
  gap: 0.85rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.buttons {
  display: flex;
  gap: 0.5rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.field.grow {
  flex: 1 1 160px;
}
.field.wide {
  flex-basis: 240px;
}
.field input[type='range'] {
  accent-color: var(--accent);
}
.field input[type='text'],
.field select {
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
  min-width: 0;
}
.check {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.9rem;
  cursor: pointer;
  padding-bottom: 0.35rem;
}
.file-name {
  font-size: 0.85rem;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
  align-self: center;
}
.sample {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 5rem;
  padding: 0.75rem;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.checker {
  background-color: #fff;
  background-image:
    linear-gradient(45deg, #eee 25%, transparent 25%),
    linear-gradient(-45deg, #eee 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #eee 75%),
    linear-gradient(-45deg, transparent 75%, #eee 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}
.sample-canvas {
  display: block;
  max-width: 100%;
  max-height: 7rem;
}
.date-group {
  display: flex;
  gap: 0.5rem;
  flex: 1 1 16rem;
  max-width: 24rem;
}
.date-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0.3rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg, #fff);
  font: inherit;
  font-size: 0.85rem;
}
.preview-area {
  display: flex;
  justify-content: center;
  background: var(--bg);
  border-radius: var(--radius);
  padding: 0.75rem;
}
.canvas-wrap {
  position: relative;
  display: inline-block;
  max-width: 100%;
  user-select: none;
  line-height: 0;
}
.preview {
  display: block;
  max-width: 100%;
  max-height: 44rem;
  height: auto;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
}
.stamp {
  position: absolute;
  box-sizing: border-box;
  outline: 1px dashed transparent;
  cursor: move;
  touch-action: none;
}
.stamp:hover {
  outline-color: var(--accent);
}
.stamp.selected {
  outline: 2px dashed var(--accent);
  outline-offset: 1px;
}
.stamp img {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
  -webkit-user-drag: none;
}
.handle {
  position: absolute;
  right: -9px;
  bottom: -9px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  cursor: nwse-resize;
  touch-action: none;
}
@media (pointer: coarse) {
  .handle {
    right: -13px;
    bottom: -13px;
    width: 26px;
    height: 26px;
  }
}
.pager {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.9rem;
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
.actions {
  display: flex;
  justify-content: flex-end;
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
