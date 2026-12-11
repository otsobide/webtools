<script setup lang="ts">
/**
 * Flippy.vue
 *
 * Multi-image dropzone, a list of the loaded images (tap one to preview
 * it), the transform controls (quarter turns, flips, free angle) and the
 * output settings (format, quality, background). Every image in the list
 * shares the same transform.
 *
 * Only small upright copies stay in memory: a thumbnail per image and a
 * preview of the selected one. Exports decode each file again at full
 * size, one at a time, so a batch of large photos doesn't pile up decoded
 * bitmaps. The preview goes through the same `render` as the export, so
 * what's on screen is what gets saved. Thumbnails follow the transform
 * with an equivalent CSS transform instead of being redrawn.
 */
import type { FlippyFormat, FlippyFormatChoice, FlipTransform } from '~/composables/useFlippy'
import { FLIPPY_FORMAT_CHOICES, FLIPPY_IDENTITY } from '~/composables/useFlippy'

const { t } = useI18n()
const {
  rotateQuarter,
  flip,
  wrapAngle,
  transformMatrix,
  outputSize,
  resolveFormat,
  extForMime,
  decode,
  render,
  uprightCopy,
  exportImage,
} = useFlippy()

interface Item {
  id: number
  file: File
  /** Upright size, after any EXIF orientation. */
  width: number
  height: number
  thumb: string
}

const PREVIEW_LONG_SIDE = 1200
const THUMB_LONG_SIDE = 96
/** Browsers drop or block downloads fired back to back. */
const DOWNLOAD_GAP_MS = 400

const FORMAT_NAMES: Record<FlippyFormat, string> = { png: 'PNG', jpeg: 'JPG', webp: 'WebP' }

const items = ref<Item[]>([])
const selectedId = ref<number | null>(null)
const transform = ref<FlipTransform>({ ...FLIPPY_IDENTITY })
const formatChoice = ref<FlippyFormatChoice>('original')
const quality = ref(92)
const background = ref('#ffffff')
const transparent = ref(true)

const isDragging = ref(false)
const isLoading = ref(false)
const isProcessing = ref(false)
const progress = ref({ current: 0, total: 0 })
const errorMessage = ref<string | null>(null)
const notices = ref<string[]>([])
const fileInput = ref<HTMLInputElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

/** Upright, downscaled copy of the selected image, tagged with its id. */
const preview = shallowRef<{ id: number; canvas: HTMLCanvasElement } | null>(null)
let nextId = 0
let previewToken = 0

const selected = computed(
  () => items.value.find((i) => i.id === selectedId.value) ?? items.value[0] ?? null,
)

const formatOf = (item: Item) => resolveFormat(formatChoice.value, item.file.type)

/** JPEG can't hold alpha, so it always gets the background color. */
const fillFor = (item: Item) =>
  formatOf(item) === 'jpeg' || !transparent.value ? background.value : null

const anyLossy = computed(() => items.value.some((i) => formatOf(i) !== 'png'))
const anyJpeg = computed(() => items.value.some((i) => formatOf(i) === 'jpeg'))
const allJpeg = computed(() => items.value.length > 0 && items.value.every((i) => formatOf(i) === 'jpeg'))

const originalLabel = computed(() => {
  const base = t('flippy.format.original')
  const formats = new Set(items.value.map((i) => FORMAT_NAMES[formatOf(i)]))
  return formatChoice.value === 'original' && formats.size === 1
    ? `${base} (${[...formats][0]})`
    : base
})

const sizeAfter = (item: Item) => outputSize(item.width, item.height, transformMatrix(transform.value))

const selectedOutput = computed(() => (selected.value ? sizeAfter(selected.value) : null))

const isIdentity = computed(() => {
  const tr = transform.value
  return tr.quarter === 0 && tr.angle === 0 && !tr.flipH && !tr.flipV
})

/** Same composition as the canvas matrix: R(angle)·F·R(quarter). */
const thumbStyle = computed(() => {
  const tr = transform.value
  return {
    transform: `rotate(${tr.angle}deg) scale(${tr.flipH ? -1 : 1}, ${tr.flipV ? -1 : 1}) rotate(${tr.quarter * 90}deg)`,
  }
})

/** Number fields yield '' while being edited; keep the last valid angle. */
const angle = computed({
  get: () => transform.value.angle,
  set: (v: number | string) => {
    const n = Number(v)
    if (v === '' || !Number.isFinite(n)) return
    transform.value = { ...transform.value, angle: wrapAngle(Math.round(n * 10) / 10) }
  },
})

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const renderPreview = () => {
  const p = preview.value
  const item = selected.value
  if (!p || !item || p.id !== item.id || !canvasRef.value) return
  try {
    render(
      canvasRef.value,
      p.canvas,
      p.canvas.width,
      p.canvas.height,
      transformMatrix(transform.value),
      fillFor(item),
    )
  } catch {
    errorMessage.value = t('flippy.errors.preview')
  }
}

const loadPreview = async (item: Item) => {
  // Selections can overlap while a large file decodes; only the latest lands.
  const token = ++previewToken
  try {
    const { bitmap, orientation } = await decode(item.file)
    try {
      const canvas = uprightCopy(bitmap, orientation, PREVIEW_LONG_SIDE)
      if (token === previewToken) preview.value = { id: item.id, canvas }
    } finally {
      bitmap.close()
    }
  } catch {
    if (token === previewToken) errorMessage.value = t('flippy.errors.preview')
  }
}

const select = (item: Item) => {
  if (selectedId.value === item.id) return
  selectedId.value = item.id
  void loadPreview(item)
}

const addFiles = async (files: FileList | File[]) => {
  errorMessage.value = null
  const failed: string[] = []
  isLoading.value = true
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) {
      failed.push(file.name)
      continue
    }
    try {
      const { bitmap, orientation } = await decode(file)
      try {
        const upright = outputSize(
          bitmap.width,
          bitmap.height,
          transformMatrix(FLIPPY_IDENTITY, orientation),
        )
        const item: Item = {
          id: ++nextId,
          file,
          width: upright.width,
          height: upright.height,
          thumb: uprightCopy(bitmap, orientation, THUMB_LONG_SIDE).toDataURL(),
        }
        items.value.push(item)
        if (!preview.value) {
          selectedId.value = item.id
          previewToken++
          preview.value = { id: item.id, canvas: uprightCopy(bitmap, orientation, PREVIEW_LONG_SIDE) }
        }
      } finally {
        bitmap.close()
      }
    } catch {
      failed.push(file.name)
    }
  }
  isLoading.value = false
  if (failed.length) errorMessage.value = t('flippy.errors.notImage', { names: failed.join(', ') })
}

const onDrop = (event: DragEvent) => {
  isDragging.value = false
  if (event.dataTransfer?.files?.length) void addFiles(event.dataTransfer.files)
}

const onSelect = (event: Event) => {
  const target = event.target as HTMLInputElement
  if (target.files?.length) void addFiles(Array.from(target.files))
  target.value = ''
}

const pickFiles = () => {
  if (!isLoading.value && !isProcessing.value) fileInput.value?.click()
}

const remove = (item: Item) => {
  items.value = items.value.filter((i) => i.id !== item.id)
  if (selectedId.value !== item.id) return
  const next = items.value[0]
  selectedId.value = next?.id ?? null
  preview.value = null
  previewToken++
  if (next) void loadPreview(next)
}

const clear = () => {
  items.value = []
  selectedId.value = null
  preview.value = null
  previewToken++
  transform.value = { ...FLIPPY_IDENTITY }
  errorMessage.value = null
  notices.value = []
}

const rotate = (dir: 1 | -1) => {
  transform.value = rotateQuarter(transform.value, dir)
}

const mirror = (axis: 'h' | 'v') => {
  transform.value = flip(transform.value, axis)
}

const reset = () => {
  transform.value = { ...FLIPPY_IDENTITY }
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Export `list` one after the other with the settings as they were when
 * the button was pressed, so tweaking controls mid-batch can't mix
 * results.
 */
const exportItems = async (list: Item[]) => {
  if (isProcessing.value || list.length === 0) return
  isProcessing.value = true
  errorMessage.value = null
  notices.value = []
  const tr = { ...transform.value }
  const settings = {
    quality: quality.value,
    background: background.value,
    transparent: transparent.value,
  }
  const failed: string[] = []
  progress.value = { current: 0, total: list.length }
  try {
    for (const [i, item] of list.entries()) {
      progress.value = { current: i + 1, total: list.length }
      if (i > 0) await pause(DOWNLOAD_GAP_MS)
      try {
        const res = await exportImage(item.file, tr, { ...settings, format: formatOf(item) })
        const base = item.file.name.replace(/\.[^/.]+$/, '')
        save(res.blob, `${base}-flippy.${extForMime(res.blob.type)}`)
        if (res.downscaled) {
          notices.value.push(
            t('flippy.downscaled', { name: item.file.name, width: res.width, height: res.height }),
          )
        }
      } catch {
        failed.push(item.file.name)
      }
    }
  } finally {
    isProcessing.value = false
    progress.value = { current: 0, total: 0 }
  }
  if (failed.length) errorMessage.value = t('flippy.errors.export', { names: failed.join(', ') })
}

const downloadLabel = computed(() => {
  if (isProcessing.value && progress.value.total > 1) {
    return t('flippy.actions.saving', progress.value)
  }
  if (isProcessing.value) return t('flippy.actions.processing')
  return items.value.length > 1
    ? t('flippy.actions.downloadAll', { count: items.value.length })
    : t('flippy.actions.download')
})

// `post` so the canvas exists when the first preview lands right after load.
watch([preview, transform, formatChoice, background, transparent], renderPreview, {
  flush: 'post',
})
</script>

<template>
  <div class="flippy">
    <div
      v-if="items.length === 0"
      class="dropzone"
      :class="{ active: isDragging }"
      @dragover.prevent="isDragging = true"
      @dragleave.prevent="isDragging = false"
      @drop.prevent="onDrop"
      @click="pickFiles"
    >
      <p>{{ isLoading ? t('flippy.actions.loading') : t('flippy.dropzone') }}</p>
      <p class="hint">{{ t('flippy.dropzoneHint') }}</p>
    </div>
    <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onSelect" />

    <template v-if="items.length > 0 && selected">
      <div
        class="card"
        :class="{ 'drop-target': isDragging }"
        @dragover.prevent="isDragging = true"
        @dragleave.prevent="isDragging = false"
        @drop.prevent="onDrop"
      >
        <header class="list-header">
          <span class="list-title">{{ t('flippy.list.title', { count: items.length }) }}</span>
          <div class="list-actions">
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="isLoading || isProcessing"
              @click="pickFiles"
            >
              {{ isLoading ? t('flippy.actions.loading') : t('flippy.actions.add') }}
            </button>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="isProcessing"
              @click="clear"
            >
              {{ t('flippy.actions.clear') }}
            </button>
          </div>
        </header>

        <ul class="file-list">
          <li
            v-for="item in items"
            :key="item.id"
            class="file-row"
            :class="{ selected: item.id === selected.id }"
          >
            <button
              class="row-main"
              type="button"
              :title="t('flippy.list.preview')"
              :aria-pressed="item.id === selected.id"
              @click="select(item)"
            >
              <span class="thumb">
                <img :src="item.thumb" alt="" :style="thumbStyle" />
              </span>
              <span class="meta">
                <span class="name" :title="item.file.name">{{ item.file.name }}</span>
                <span class="sub">
                  {{ item.width }}×{{ item.height }}
                  <template v-if="!isIdentity">
                    → {{ sizeAfter(item).width }}×{{ sizeAfter(item).height }}
                  </template>
                  · {{ formatBytes(item.file.size) }}
                </span>
              </span>
            </button>
            <div class="row-actions">
              <button
                v-if="items.length > 1"
                class="btn-icon"
                type="button"
                :disabled="isProcessing"
                :title="t('flippy.actions.downloadOne')"
                :aria-label="t('flippy.actions.downloadOne')"
                @click="exportItems([item])"
              >
                ↓
              </button>
              <button
                class="btn-icon"
                type="button"
                :disabled="isProcessing"
                :title="t('flippy.actions.remove')"
                :aria-label="t('flippy.actions.remove')"
                @click="remove(item)"
              >
                ×
              </button>
            </div>
          </li>
        </ul>
        <p v-if="items.length > 1" class="hint">{{ t('flippy.list.hint') }}</p>
      </div>

      <div class="card">
        <div class="stage">
          <canvas v-show="preview" ref="canvasRef" class="preview" />
          <p v-if="!preview" class="hint">{{ t('flippy.actions.loading') }}</p>
        </div>
        <p v-if="selectedOutput" class="size-line">
          {{ t('flippy.preview.size', { width: selectedOutput.width, height: selectedOutput.height }) }}
        </p>

        <div class="toolbar">
          <button class="btn btn-ghost btn-sm" type="button" :disabled="isProcessing" @click="rotate(-1)">
            ↺ {{ t('flippy.transform.rotateLeft') }}
          </button>
          <button class="btn btn-ghost btn-sm" type="button" :disabled="isProcessing" @click="rotate(1)">
            ↻ {{ t('flippy.transform.rotateRight') }}
          </button>
          <button class="btn btn-ghost btn-sm" type="button" :disabled="isProcessing" @click="mirror('h')">
            ⇆ {{ t('flippy.transform.flipH') }}
          </button>
          <button class="btn btn-ghost btn-sm" type="button" :disabled="isProcessing" @click="mirror('v')">
            ⇅ {{ t('flippy.transform.flipV') }}
          </button>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="isProcessing || isIdentity"
            @click="reset"
          >
            {{ t('flippy.transform.reset') }}
          </button>
        </div>

        <div class="field">
          <span>{{ t('flippy.transform.angle') }} (°)</span>
          <div class="range-num">
            <input
              v-model.number="angle"
              type="range"
              min="-45"
              max="45"
              step="0.5"
              :disabled="isProcessing"
              :aria-label="t('flippy.transform.angle')"
            />
            <input
              v-model.number="angle"
              type="number"
              min="-180"
              max="180"
              step="0.1"
              class="num"
              :disabled="isProcessing"
              :aria-label="t('flippy.transform.angle')"
            />
          </div>
        </div>
        <p class="hint">{{ t('flippy.transform.angleHint') }}</p>
      </div>

      <div class="card">
        <div class="row">
          <label class="field grow">
            <span>{{ t('flippy.format.label') }}</span>
            <select v-model="formatChoice">
              <option v-for="f in FLIPPY_FORMAT_CHOICES" :key="f" :value="f">
                {{ f === 'original' ? originalLabel : t(`flippy.format.${f}`) }}
              </option>
            </select>
          </label>
          <label v-if="anyLossy" class="field grow">
            <span>{{ t('flippy.format.quality') }} ({{ quality }})</span>
            <input v-model.number="quality" type="range" min="40" max="100" />
          </label>
        </div>
        <p v-if="formatChoice === 'original'" class="hint">{{ t('flippy.format.originalHint') }}</p>

        <div class="row">
          <label class="field">
            <span>{{ t('flippy.background.label') }}</span>
            <input
              v-model="background"
              type="color"
              class="color-input"
              :disabled="transparent && !anyJpeg"
            />
          </label>
          <label class="check" :class="{ disabled: allJpeg }">
            <input v-model="transparent" type="checkbox" :disabled="allJpeg" />
            <span>{{ t('flippy.background.transparent') }}</span>
          </label>
        </div>
        <p class="hint">{{ t('flippy.background.hint') }}</p>

        <p class="hint">{{ anyLossy ? t('flippy.format.lossy') : t('flippy.format.lossless') }}</p>
        <p class="hint">{{ t('flippy.exifNote') }}</p>

        <div class="actions">
          <button
            class="btn"
            type="button"
            :disabled="isProcessing || isLoading"
            @click="exportItems(items)"
          >
            {{ downloadLabel }}
          </button>
        </div>
        <p v-for="(n, i) in notices" :key="i" class="hint notice">{{ n }}</p>
      </div>
    </template>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
  </div>
</template>

<style scoped>
.flippy {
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
.card.drop-target {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.list-title {
  font-weight: 600;
  font-size: 0.95rem;
}
.list-actions {
  display: inline-flex;
  gap: 0.4rem;
}
.file-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  max-height: 20rem;
  overflow-y: auto;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem 0.4rem 0.4rem;
  background: var(--bg, #fff);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.file-row.selected {
  border-color: var(--accent);
}
.row-main {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  min-width: 0;
  background: none;
  border: 0;
  padding: 0;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.thumb {
  flex: none;
  width: 3rem;
  height: 3rem;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 6px;
  background: var(--surface);
}
.thumb img {
  max-width: 100%;
  max-height: 100%;
  display: block;
  transition: transform 0.15s ease;
}
.meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.name {
  font-size: 0.92rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  font-size: 0.78rem;
  color: var(--muted);
}
.row-actions {
  display: inline-flex;
  gap: 0.25rem;
}
.btn-icon {
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 6px;
  width: 1.8rem;
  height: 1.8rem;
  cursor: pointer;
  color: inherit;
}
.btn-icon:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.stage {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 8rem;
  background: var(--bg);
  border-radius: var(--radius);
  padding: 0.75rem;
}
/* The checkerboard shows through wherever the result is transparent. */
.preview {
  display: block;
  max-width: 100%;
  max-height: 28rem;
  height: auto;
  background-color: #fff;
  background-image:
    linear-gradient(45deg, #ddd8ce 25%, transparent 25%),
    linear-gradient(-45deg, #ddd8ce 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #ddd8ce 75%),
    linear-gradient(-45deg, transparent 75%, #ddd8ce 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
}
.size-line {
  margin: 0;
  text-align: center;
  font-size: 0.85rem;
  color: var(--muted);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.4rem;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.field.grow {
  flex: 1 1 200px;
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
  width: 5rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.row {
  display: flex;
  gap: 0.85rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.color-input {
  height: 2.4rem;
  width: 3.5rem;
  padding: 0.2rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  cursor: pointer;
}
.color-input:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.9rem;
  min-height: 2.4rem;
  cursor: pointer;
}
.check.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.actions {
  display: flex;
  justify-content: flex-end;
}
.notice {
  color: var(--ink);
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
