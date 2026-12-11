<script setup lang="ts">
/**
 * Typewriter.vue
 *
 * Image dropzone, conversion controls (character set, width, cell shape,
 * brightness, contrast, invert, color, dithering) and a live preview of
 * the text with copy, .txt and PNG downloads.
 *
 * Conversions are debounced so dragging the width slider doesn't run one
 * per step. The preview is a real `<pre>`, so the text can be selected.
 * It's laid out at a fixed font size and scaled with a CSS transform to
 * fit the card, because shrinking the font itself runs into the minimum
 * font size some browsers enforce (12 px by default in Chinese and
 * Japanese Chrome). Its line height comes from the measured character
 * width and the chosen cell shape, so it shows the same geometry as the
 * PNG.
 */
import type { AsciiArt, TypewriterOptions } from '~/composables/useTypewriter'
import { TYPEWRITER_LIMITS, TYPEWRITER_RAMPS } from '~/composables/useTypewriter'

const { t } = useI18n()
const { gridFor, convert, toText, toHtml, rampSample, loadImage, sample, renderPng } =
  useTypewriter()

const DEBOUNCE_MS = 80
const PREVIEW_FONT_PX = 12
const MAX_PREVIEW_SCALE = 2
const PROBE = 'M'.repeat(50)

const DEFAULTS: TypewriterOptions = {
  columns: 100,
  ramp: 'classic',
  invert: false,
  brightness: 0,
  contrast: 0,
  aspect: 0.5,
  color: false,
  dither: true,
}

interface Source {
  file: File
  canvas: HTMLCanvasElement
  width: number
  height: number
}

const source = shallowRef<Source | null>(null)
const art = shallowRef<AsciiArt | null>(null)
/** Set when a tall image forced fewer columns than requested. */
const cappedTo = ref<number | null>(null)
const opts = reactive<TypewriterOptions>({ ...DEFAULTS })

const isDragging = ref(false)
const isOpening = ref(false)
const isRendering = ref(false)
const copied = ref(false)
const errorMessage = ref<string | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const wrapRef = ref<HTMLDivElement | null>(null)
const preRef = ref<HTMLPreElement | null>(null)
const probeRef = ref<HTMLSpanElement | null>(null)

const charWidth = ref(PREVIEW_FONT_PX * 0.6)
const scale = ref(1)
const offsetX = ref(0)
const boxHeight = ref(0)

const { minColumns, maxColumns, maxRows } = TYPEWRITER_LIMITS

const text = computed(() => (art.value ? toText(art.value) : ''))
const html = computed(() => (art.value?.colors ? toHtml(art.value) : null))

/** Number fields yield '' while being edited; keep the last valid width. */
const columns = computed({
  get: () => opts.columns,
  set: (v: number | string) => {
    const n = Number(v)
    if (v !== '' && Number.isFinite(n)) opts.columns = n
  },
})

const settleColumns = () => {
  opts.columns = Math.min(maxColumns, Math.max(minColumns, Math.round(opts.columns)))
}

const preStyle = computed(() => ({
  fontSize: `${PREVIEW_FONT_PX}px`,
  lineHeight: `${charWidth.value / opts.aspect}px`,
  transform: `translateX(${offsetX.value}px) scale(${scale.value})`,
}))

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const compute = () => {
  const s = source.value
  if (!s) return
  try {
    const o = { ...opts }
    const grid = gridFor(s.canvas.width, s.canvas.height, o)
    const requested = Math.min(maxColumns, Math.max(minColumns, Math.round(o.columns)))
    cappedTo.value = grid.columns < requested ? grid.columns : null
    art.value = convert(sample(s.canvas, grid, o.invert), grid, o)
  } catch {
    errorMessage.value = t('typewriter.errors.generic')
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
const schedule = () => {
  clearTimeout(timer)
  timer = setTimeout(compute, DEBOUNCE_MS)
}

const measureChar = () => {
  const w = probeRef.value?.getBoundingClientRect().width
  if (w) charWidth.value = w / PROBE.length
}

/** Scale the preview to the card's width; `scrollWidth` ignores transforms. */
const fit = () => {
  const wrap = wrapRef.value
  const pre = preRef.value
  if (!wrap || !pre) return
  const style = getComputedStyle(wrap)
  const avail =
    wrap.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const w = pre.scrollWidth
  const h = pre.scrollHeight
  if (!w || !h || avail <= 0) return
  const s = Math.min(MAX_PREVIEW_SCALE, avail / w)
  scale.value = s
  offsetX.value = Math.max(0, (avail - w * s) / 2)
  boxHeight.value = h * s
}

const loadFile = async (file: File) => {
  errorMessage.value = null
  if (!file.type.startsWith('image/')) {
    errorMessage.value = t('typewriter.errors.notImage', { name: file.name })
    return
  }
  isOpening.value = true
  try {
    const { canvas, width, height } = await loadImage(file)
    source.value = { file, canvas, width, height }
    clearTimeout(timer)
    compute()
  } catch {
    errorMessage.value = t('typewriter.errors.notImage', { name: file.name })
  } finally {
    isOpening.value = false
  }
}

const onDrop = (event: DragEvent) => {
  isDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) void loadFile(file)
}

const onSelect = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (file) void loadFile(file)
  target.value = ''
}

const clear = () => {
  clearTimeout(timer)
  source.value = null
  art.value = null
  cappedTo.value = null
  errorMessage.value = null
}

const resetOptions = () => {
  Object.assign(opts, DEFAULTS)
}

const baseName = () => source.value?.file.name.replace(/\.[^/.]+$/, '') ?? 'typewriter'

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

const copy = async () => {
  if (!text.value) return
  try {
    await navigator.clipboard.writeText(text.value)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    errorMessage.value = t('typewriter.errors.copy')
  }
}

const downloadTxt = () => {
  if (!text.value) return
  save(new Blob([`${text.value}\n`], { type: 'text/plain;charset=utf-8' }), `${baseName()}-typewriter.txt`)
}

const downloadPng = async () => {
  if (!art.value || isRendering.value) return
  isRendering.value = true
  errorMessage.value = null
  try {
    const blob = await renderPng(art.value, { invert: opts.invert, aspect: opts.aspect })
    save(blob, `${baseName()}-typewriter.png`)
  } catch {
    errorMessage.value = t('typewriter.errors.generic')
  } finally {
    isRendering.value = false
  }
}

watch(opts, schedule, { deep: true })
// `post` so the new text is laid out before it's measured.
watch([art, () => opts.aspect, charWidth], fit, { flush: 'post' })
watch(wrapRef, (el, _old, onCleanup) => {
  if (!el) return
  const observer = new ResizeObserver(fit)
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})

onMounted(measureChar)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div class="typewriter">
    <span ref="probeRef" class="probe" aria-hidden="true">{{ PROBE }}</span>

    <div
      v-if="!source"
      class="dropzone"
      :class="{ active: isDragging }"
      @dragover.prevent="isDragging = true"
      @dragleave.prevent="isDragging = false"
      @drop.prevent="onDrop"
      @click="!isOpening && fileInput?.click()"
    >
      <p>{{ isOpening ? t('typewriter.actions.opening') : t('typewriter.dropzone') }}</p>
      <p class="hint">{{ t('typewriter.dropzoneHint') }}</p>
      <input ref="fileInput" type="file" accept="image/*" hidden @change="onSelect" />
    </div>

    <template v-else>
      <div class="card">
        <header class="file-header">
          <div class="meta">
            <span class="name" :title="source.file.name">{{ source.file.name }}</span>
            <span class="sub">
              {{ source.width }}×{{ source.height }} · {{ formatBytes(source.file.size) }}
            </span>
          </div>
          <button class="btn btn-ghost btn-sm" type="button" @click="clear">
            {{ t('typewriter.actions.change') }}
          </button>
        </header>
      </div>

      <div class="card">
        <div class="row">
          <label class="field grow">
            <span>{{ t('typewriter.ramp.label') }}</span>
            <select v-model="opts.ramp">
              <option v-for="r in TYPEWRITER_RAMPS" :key="r" :value="r">
                {{ t(`typewriter.ramp.${r}`) }} · {{ rampSample(r) }}
              </option>
            </select>
          </label>
          <div class="field grow">
            <span>{{ t('typewriter.columns') }}</span>
            <div class="range-num">
              <input
                v-model.number="columns"
                type="range"
                :min="minColumns"
                :max="maxColumns"
                :aria-label="t('typewriter.columns')"
              />
              <input
                v-model.number="columns"
                type="number"
                :min="minColumns"
                :max="maxColumns"
                class="num"
                :aria-label="t('typewriter.columns')"
                @change="settleColumns"
              />
            </div>
          </div>
        </div>

        <div class="row">
          <label class="field grow">
            <span>{{ t('typewriter.brightness') }} ({{ opts.brightness }})</span>
            <input v-model.number="opts.brightness" type="range" min="-100" max="100" />
          </label>
          <label class="field grow">
            <span>{{ t('typewriter.contrast') }} ({{ opts.contrast }})</span>
            <input v-model.number="opts.contrast" type="range" min="-100" max="100" />
          </label>
          <label class="field grow">
            <span>{{ t('typewriter.aspect') }} ({{ opts.aspect.toFixed(2) }})</span>
            <input v-model.number="opts.aspect" type="range" min="0.3" max="1" step="0.05" />
          </label>
        </div>
        <p class="hint">{{ t('typewriter.aspectHint') }}</p>

        <div class="checks">
          <label class="check">
            <input v-model="opts.invert" type="checkbox" />
            <span>{{ t('typewriter.invert') }}</span>
          </label>
          <label class="check">
            <input v-model="opts.color" type="checkbox" />
            <span>{{ t('typewriter.color') }}</span>
          </label>
          <label v-if="opts.ramp === 'braille'" class="check">
            <input v-model="opts.dither" type="checkbox" />
            <span>{{ t('typewriter.dither') }}</span>
          </label>
          <button class="btn btn-ghost btn-sm reset" type="button" @click="resetOptions">
            {{ t('typewriter.actions.reset') }}
          </button>
        </div>
      </div>

      <div v-if="art" class="card">
        <header class="preview-header">
          <span class="size">
            {{ t('typewriter.preview.size', { columns: art.columns, rows: art.rows }) }}
          </span>
          <div class="preview-actions">
            <button class="btn btn-ghost btn-sm" type="button" @click="copy">
              {{ copied ? t('typewriter.actions.copied') : t('typewriter.actions.copy') }}
            </button>
            <button class="btn btn-ghost btn-sm" type="button" @click="downloadTxt">
              {{ t('typewriter.actions.downloadTxt') }}
            </button>
            <button
              class="btn btn-sm"
              type="button"
              :disabled="isRendering"
              @click="downloadPng"
            >
              {{ isRendering ? t('typewriter.actions.processing') : t('typewriter.actions.downloadPng') }}
            </button>
          </div>
        </header>
        <p v-if="cappedTo" class="hint">
          {{ t('typewriter.preview.capped', { columns: cappedTo, rows: maxRows }) }}
        </p>

        <div ref="wrapRef" class="ascii-wrap" :class="{ dark: opts.invert }">
          <div class="ascii-box" :style="{ height: `${boxHeight}px` }">
            <pre v-if="html !== null" ref="preRef" class="ascii" :style="preStyle" v-html="html" />
            <pre v-else ref="preRef" class="ascii" :style="preStyle">{{ text }}</pre>
          </div>
        </div>
        <p v-if="opts.color" class="hint">{{ t('typewriter.preview.colorHint') }}</p>
      </div>
    </template>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
.typewriter {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
/* Same font as the preview, never scaled: one character's advance. */
.probe {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
  white-space: pre;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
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
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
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
  flex: 1 1 180px;
}
.field select {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.range-num {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.range-num input[type='range'] {
  flex: 1;
  min-width: 0;
}
.range-num .num {
  width: 4.75rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.checks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1.25rem;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.9rem;
  cursor: pointer;
}
.reset {
  margin-left: auto;
}
.preview-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem 0.75rem;
  flex-wrap: wrap;
}
.size {
  font-size: 0.85rem;
  color: var(--muted);
}
.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.ascii-wrap {
  background: #ffffff;
  color: #1f1b16;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 0.75rem;
  overflow: hidden;
}
.ascii-wrap.dark {
  background: #16130f;
  color: #f2eee8;
  border-color: #16130f;
}
.ascii-box {
  position: relative;
  overflow: hidden;
}
.ascii {
  position: absolute;
  top: 0;
  left: 0;
  margin: 0;
  width: max-content;
  white-space: pre;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  transform-origin: 0 0;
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
