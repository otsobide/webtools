<script setup lang="ts">
/**
 * Barcody.vue
 *
 * Symbology picker, data input and a live SVG preview with copy and
 * SVG/PNG downloads, plus the rendering options (module width, bar
 * height, quiet zone, text, colors). Each symbology keeps its own input,
 * so switching back and forth doesn't lose what was typed, and starts
 * from a valid example. Below the preview: the check digit (calculated
 * or verified), the Code 128 code sets and the output size. Warnings,
 * not errors, for a quiet zone under the spec minimum and for colors a
 * scanner may not read.
 */
import type { BarcodyError, BarcodySymbology } from '~/composables/useBarcody'
import { BARCODY_EXAMPLES, BARCODY_MIN_QUIET, BARCODY_SYMBOLOGIES } from '~/composables/useBarcody'

const { t } = useI18n()
const { encode, renderSvg, svgToPng, hasScanContrast } = useBarcody()

/** Product names, the same in every language. */
const SYMBOLOGY_NAMES: Record<BarcodySymbology, string> = {
  ean13: 'EAN-13',
  ean8: 'EAN-8',
  upca: 'UPC-A',
  code128: 'Code 128',
  code39: 'Code 39',
}
const ESCAPE_LIST = '\\n \\r \\t \\\\ \\xHH'
const CODE39_SYMBOLS = '- . $ / + %'

const symbology = ref<BarcodySymbology>('ean13')
const inputs = ref<Record<BarcodySymbology, string>>({ ...BARCODY_EXAMPLES })
const moduleWidth = ref(2)
const barHeight = ref(100)
const quietZone = ref(12)
const showText = ref(true)
const fgColor = ref('#000000')
const bgColor = ref('#ffffff')
const code39Check = ref(false)
const code128Escapes = ref(false)
const copied = ref(false)
const pngError = ref(false)

const input = computed({
  get: () => inputs.value[symbology.value],
  set: (v: string) => (inputs.value[symbology.value] = v),
})

const result = computed(() => {
  if (input.value.trim().length === 0) return null
  return encode(symbology.value, input.value, {
    code39Check: code39Check.value,
    code128Escapes: code128Escapes.value,
  })
})

const encoding = computed(() => (result.value?.ok ? result.value.encoding : null))

const rendered = computed(() =>
  encoding.value
    ? renderSvg(encoding.value, {
        moduleWidth: moduleWidth.value,
        barHeight: barHeight.value,
        quietZone: quietZone.value,
        showText: showText.value,
        fgColor: fgColor.value,
        bgColor: bgColor.value,
      })
    : null,
)

const errorMessage = computed(() => {
  if (!result.value || result.value.ok) return null
  const { code, params } = result.value.error as BarcodyError
  const extra = { list: ESCAPE_LIST, symbols: CODE39_SYMBOLS, name: SYMBOLOGY_NAMES[symbology.value] }
  return t(`barcody.errors.${code}`, { ...extra, ...params })
})

const details = computed(() => {
  const enc = encoding.value
  if (!enc) return []
  const lines: string[] = []
  if (enc.check && enc.symbology === 'code39') {
    lines.push(t('barcody.info.checkChar', { char: enc.check.value }))
  } else if (enc.check) {
    lines.push(t(enc.check.computed ? 'barcody.info.checkComputed' : 'barcody.info.checkVerified', { digit: enc.check.value }))
  }
  if (enc.codeSets) lines.push(t('barcody.info.codeSets', { sets: enc.codeSets.join(' → ') }))
  if (enc.checksum !== undefined) lines.push(t('barcody.info.checksum', { value: enc.checksum }))
  if (rendered.value) {
    lines.push(t('barcody.info.size', { width: rendered.value.width, height: rendered.value.height }))
  }
  return lines
})

const minQuiet = computed(() => BARCODY_MIN_QUIET[symbology.value])
const quietLow = computed(() => Number(quietZone.value) < minQuiet.value)
const lowContrast = computed(() => !hasScanContrast(fgColor.value, bgColor.value))

watch(rendered, () => {
  pngError.value = false
})

const fileBase = computed(() => {
  const data = (encoding.value?.data ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)
  return `barcode-${symbology.value}${data ? `-${data}` : ''}`
})

const download = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const copySvg = async () => {
  if (!rendered.value) return
  try {
    await navigator.clipboard.writeText(rendered.value.svg)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    // silent
  }
}

const downloadSvg = () => {
  if (!rendered.value) return
  download(new Blob([rendered.value.svg], { type: 'image/svg+xml;charset=utf-8' }), `${fileBase.value}.svg`)
}

const downloadPng = async () => {
  if (!rendered.value) return
  pngError.value = false
  try {
    download(await svgToPng(rendered.value), `${fileBase.value}.png`)
  } catch {
    pngError.value = true
  }
}

const loadExample = () => {
  input.value = BARCODY_EXAMPLES[symbology.value]
}
</script>

<template>
  <div class="barcody">
    <div class="card">
      <div class="row">
        <label class="field sym-field">
          <span>{{ t('barcody.symbology') }}</span>
          <select v-model="symbology">
            <option v-for="s in BARCODY_SYMBOLOGIES" :key="s" :value="s">{{ SYMBOLOGY_NAMES[s] }}</option>
          </select>
        </label>
        <label class="field grow">
          <span>{{ t('barcody.data') }}</span>
          <input
            v-model="input"
            type="text"
            class="text-input mono"
            spellcheck="false"
            autocomplete="off"
            :inputmode="symbology === 'code128' || symbology === 'code39' ? 'text' : 'numeric'"
            :placeholder="t(`barcody.placeholders.${symbology}`)"
          />
        </label>
        <button class="btn btn-ghost btn-sm" type="button" @click="loadExample">
          {{ t('barcody.actions.example') }}
        </button>
      </div>
      <p class="hint">{{ t(`barcody.hints.${symbology}`, { symbols: CODE39_SYMBOLS }) }}</p>
      <label v-if="symbology === 'code39'" class="chk">
        <input v-model="code39Check" type="checkbox" />
        <span>{{ t('barcody.code39Check') }}</span>
      </label>
      <label v-if="symbology === 'code128'" class="chk">
        <input v-model="code128Escapes" type="checkbox" />
        <span>{{ t('barcody.code128Escapes', { list: ESCAPE_LIST }) }}</span>
      </label>
    </div>

    <div class="layout">
      <div class="preview-card">
        <div v-if="rendered" class="preview" v-html="rendered.svg" />
        <p v-else-if="errorMessage" class="error">{{ errorMessage }}</p>
        <p v-else class="empty">{{ t('barcody.empty') }}</p>
        <ul v-if="details.length > 0" class="details">
          <li v-for="line in details" :key="line">{{ line }}</li>
        </ul>
        <div v-if="rendered" class="preview-actions">
          <button class="btn btn-ghost btn-sm" type="button" @click="copySvg">
            {{ copied ? t('barcody.actions.copied') : t('barcody.actions.copySvg') }}
          </button>
          <button class="btn btn-sm" type="button" @click="downloadSvg">
            {{ t('barcody.actions.downloadSvg') }}
          </button>
          <button class="btn btn-sm" type="button" @click="downloadPng">
            {{ t('barcody.actions.downloadPng') }}
          </button>
        </div>
        <p v-if="pngError" class="error">{{ t('barcody.errors.png') }}</p>
      </div>

      <div class="options-card card">
        <div class="row">
          <label class="field">
            <span>{{ t('barcody.moduleWidth') }}</span>
            <input v-model.number="moduleWidth" type="number" min="1" max="10" class="num-input" />
          </label>
          <label class="field">
            <span>{{ t('barcody.barHeight') }}</span>
            <input v-model.number="barHeight" type="number" min="10" max="600" step="5" class="num-input" />
          </label>
          <label class="field">
            <span>{{ t('barcody.quietZone') }}</span>
            <input v-model.number="quietZone" type="number" min="0" max="50" class="num-input" />
          </label>
        </div>
        <p class="hint">{{ t('barcody.sizeHint') }}</p>
        <label class="chk">
          <input v-model="showText" type="checkbox" />
          <span>{{ t('barcody.showText') }}</span>
        </label>
        <div class="row">
          <label class="field color-field">
            <span>{{ t('barcody.fgColor') }}</span>
            <div class="color-row">
              <input v-model="fgColor" type="color" class="color-input" />
              <input v-model="fgColor" type="text" class="hex-input mono" maxlength="7" spellcheck="false" />
            </div>
          </label>
          <label class="field color-field">
            <span>{{ t('barcody.bgColor') }}</span>
            <div class="color-row">
              <input v-model="bgColor" type="color" class="color-input" />
              <input v-model="bgColor" type="text" class="hex-input mono" maxlength="7" spellcheck="false" />
            </div>
          </label>
        </div>
        <p v-if="quietLow" class="warn">
          {{ t('barcody.warnings.quietZone', { min: minQuiet, name: SYMBOLOGY_NAMES[symbology] }) }}
        </p>
        <p v-if="lowContrast" class="warn">{{ t('barcody.warnings.contrast') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.barcody {
  display: flex;
  flex-direction: column;
  gap: 1rem;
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
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.field.grow {
  flex: 1 1 220px;
}
.sym-field {
  flex: 0 1 11rem;
}
.row {
  display: flex;
  gap: 0.75rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.row > .btn-sm {
  margin-bottom: 0.2rem;
}
.field select,
.field input {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.text-input {
  width: 100%;
}
.num-input {
  width: 6.5rem;
}
.layout {
  display: grid;
  grid-template-columns: 1fr;
  gap: 1rem;
}
@media (min-width: 800px) {
  .layout {
    grid-template-columns: 1.3fr 1fr;
  }
}
.preview-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.85rem;
  min-width: 0;
}
.preview {
  max-width: 100%;
  overflow: auto;
  display: flex;
  justify-content: center;
  /* Shows where the image ends when its background matches the card. */
  outline: 1px dashed var(--border);
}
.preview :deep(svg) {
  display: block;
  max-width: 100%;
  height: auto;
}
.empty {
  margin: 0;
  color: var(--muted);
  font-size: 0.9rem;
  text-align: center;
  padding: 2rem 0;
}
.details {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.3rem 1rem;
  font-size: 0.82rem;
  color: var(--muted);
}
.preview-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  justify-content: center;
}
.chk {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.9rem;
}
.color-field {
  flex: 1 1 160px;
}
.color-row {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
.color-row .color-input {
  width: 2.4rem;
  height: 2rem;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
}
.hex-input {
  flex: 1;
  min-width: 0;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.warn {
  margin: 0;
  font-size: 0.82rem;
  color: #8a5a00;
  background: #fdf5e3;
  border: 1px solid #f0dca8;
  border-radius: 6px;
  padding: 0.45rem 0.65rem;
}
.error {
  margin: 0;
  color: #b53a1f;
  font-size: 0.85rem;
  text-align: center;
  padding: 1rem 0;
}
.preview-actions + .error {
  padding: 0;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
