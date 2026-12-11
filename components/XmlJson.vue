<script setup lang="ts">
/**
 * XmlJson.vue
 *
 * Two-pane editor (XML ↔ JSON) in the same shape as YamlJson and
 * CsvJson: `useXmlJson.detectFormat` picks the direction from what was
 * pasted, or the user forces it, and the other pane shows the result
 * with copy, download and "use as input". Options are grouped by the
 * direction they affect; the group that doesn't apply is dimmed rather
 * than hidden, so the layout doesn't jump while typing. Errors show the
 * line and column when the parser gives them. Converted content only
 * ever goes into a textarea, never into the page as markup.
 */
import type { XmlJsonError, XmlJsonReadOptions } from '~/composables/useXmlJson'
import { XMLJSON_ATTR_PREFIXES } from '~/composables/useXmlJson'

const { t } = useI18n()
const { detectFormat, xmlToJson, jsonToXml } = useXmlJson()

type Direction = 'auto' | 'xml2json' | 'json2xml'

const XML_EXAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<catalog xmlns:dc="http://purl.org/dc/elements/1.1/">
  <!-- Two books, one with two tags and one with a single tag -->
  <book id="bk101" available="true">
    <dc:title>XML Developer's Guide</dc:title>
    <author>Gambardella, Matthew</author>
    <price currency="EUR">44.95</price>
    <tags>
      <tag>xml</tag>
      <tag>reference</tag>
    </tags>
    <summary><![CDATA[Covers <elements>, attributes & namespaces.]]></summary>
  </book>
  <book id="bk102" available="false">
    <dc:title>Midnight Rain</dc:title>
    <author>Ralls, Kim</author>
    <price currency="EUR">5.95</price>
    <tags>
      <tag>fantasy</tag>
    </tags>
  </book>
</catalog>`

const input = ref('')
const direction = ref<Direction>('auto')
const indent = ref(2)
const attrPrefix = ref('@')
const alwaysArray = ref(false)
const coerce = ref(true)
const keepComments = ref(false)
const keepCdata = ref(false)
const rootName = ref('root')
const declaration = ref(true)
const copied = ref(false)

const detected = computed(() => detectFormat(input.value))

const resolvedDirection = computed<'xml2json' | 'json2xml' | 'idle'>(() => {
  if (direction.value !== 'auto') return direction.value
  if (detected.value === 'xml') return 'xml2json'
  if (detected.value === 'json') return 'json2xml'
  return 'idle'
})

const safeIndent = computed(() => Math.max(0, Math.min(10, Math.floor(indent.value) || 0)))

const readOptions = computed<XmlJsonReadOptions>(() => ({
  attrPrefix: attrPrefix.value,
  alwaysArray: alwaysArray.value,
  coerce: coerce.value,
  keepComments: keepComments.value,
  keepCdata: keepCdata.value,
}))

const describeError = (e: XmlJsonError): string => {
  if (e.code === 'badName') return t('xmljson.errors.badName', { name: e.name ?? '', path: e.path ?? '' })
  if (e.code === 'badRootName') return t('xmljson.errors.badRootName', { name: e.name ?? '' })
  if (e.code === 'badChar') return t('xmljson.errors.badChar', { path: e.path || rootName.value })
  const head = t(`xmljson.errors.${e.code}`)
  const at = e.line ? ` — ${t('xmljson.errors.atLine', { line: e.line, col: e.col ?? '?' })}` : ''
  return e.msg ? `${head}${at}: ${e.msg}` : `${head}${at}`
}

const conversion = computed<{ output: string; error: string | null }>(() => {
  if (input.value.trim().length === 0) return { output: '', error: null }
  if (resolvedDirection.value === 'idle') return { output: '', error: t('xmljson.errors.unknownInput') }
  const result =
    resolvedDirection.value === 'xml2json'
      ? xmlToJson(input.value, readOptions.value, safeIndent.value)
      : jsonToXml(input.value, {
          attrPrefix: attrPrefix.value,
          rootName: rootName.value.trim(),
          indent: safeIndent.value,
          declaration: declaration.value,
        })
  if (result.error) return { output: '', error: describeError(result.error) }
  return { output: result.output, error: null }
})

const swap = () => {
  if (conversion.value.output.length === 0) return
  input.value = conversion.value.output
}

const copyOutput = async () => {
  if (conversion.value.output.length === 0) return
  try {
    await navigator.clipboard.writeText(conversion.value.output)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    // silent
  }
}

const download = () => {
  if (conversion.value.output.length === 0) return
  const isJson = resolvedDirection.value === 'xml2json'
  const ext = isJson ? 'json' : 'xml'
  const mime = isJson ? 'application/json' : 'application/xml'
  const blob = new Blob([conversion.value.output], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `xmljson.${ext}`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Alternates XML and JSON in auto mode; the JSON one is the XML example converted with the current options. */
const loadExample = () => {
  const wantJson =
    direction.value === 'json2xml' || (direction.value === 'auto' && detected.value === 'xml')
  input.value = wantJson
    ? xmlToJson(XML_EXAMPLE, readOptions.value, safeIndent.value || 2).output
    : XML_EXAMPLE
}

const clear = () => {
  input.value = ''
}

const directionOptions: Direction[] = ['auto', 'xml2json', 'json2xml']

const detectedLabel = computed(() => {
  if (detected.value === 'empty') return ''
  return t(`xmljson.detected.${detected.value}`)
})
</script>

<template>
  <div class="xmljson">
    <div class="card options">
      <div class="row">
        <label class="field grow">
          <span>{{ t('xmljson.direction.label') }}</span>
          <select v-model="direction">
            <option v-for="d in directionOptions" :key="d" :value="d">
              {{ t(`xmljson.direction.${d}`) }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('xmljson.indent') }}</span>
          <input v-model.number="indent" type="number" min="0" max="10" class="small-input" />
        </label>
        <label class="field">
          <span>{{ t('xmljson.attrPrefix') }}</span>
          <select v-model="attrPrefix" class="mono">
            <option v-for="p in XMLJSON_ATTR_PREFIXES" :key="p" :value="p">{{ p }}id</option>
          </select>
        </label>
        <span v-if="detectedLabel" class="detected">
          {{ t('xmljson.detected.label') }}: <strong>{{ detectedLabel }}</strong>
        </span>
      </div>
      <p class="hint">{{ t('xmljson.attrPrefixHint') }}</p>

      <div class="groups">
        <fieldset class="group" :class="{ inactive: resolvedDirection === 'json2xml' }">
          <legend>{{ t('xmljson.direction.xml2json') }}</legend>
          <label class="chk">
            <input v-model="coerce" type="checkbox" />
            <span>{{ t('xmljson.coerce') }}</span>
          </label>
          <label class="chk">
            <input v-model="alwaysArray" type="checkbox" />
            <span>{{ t('xmljson.alwaysArray') }}</span>
          </label>
          <label class="chk">
            <input v-model="keepComments" type="checkbox" />
            <span>{{ t('xmljson.keepComments') }}</span>
          </label>
          <label class="chk">
            <input v-model="keepCdata" type="checkbox" />
            <span>{{ t('xmljson.keepCdata') }}</span>
          </label>
        </fieldset>

        <fieldset class="group" :class="{ inactive: resolvedDirection === 'xml2json' }">
          <legend>{{ t('xmljson.direction.json2xml') }}</legend>
          <label class="field">
            <span>{{ t('xmljson.rootName') }}</span>
            <input v-model="rootName" type="text" spellcheck="false" class="text-input mono" />
          </label>
          <p class="hint">{{ t('xmljson.rootNameHint') }}</p>
          <label class="chk">
            <input v-model="declaration" type="checkbox" />
            <span>{{ t('xmljson.declaration') }}</span>
          </label>
        </fieldset>
      </div>
    </div>

    <div class="panes">
      <div class="pane card">
        <header class="pane-head">
          <span class="pane-title">{{ t('xmljson.input') }}</span>
          <div class="pane-actions">
            <button class="btn btn-ghost btn-sm" type="button" @click="loadExample">
              {{ t('xmljson.actions.example') }}
            </button>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="input.length === 0"
              @click="clear"
            >
              {{ t('xmljson.actions.clear') }}
            </button>
          </div>
        </header>
        <textarea
          v-model="input"
          class="editor"
          spellcheck="false"
          :placeholder="t('xmljson.inputPlaceholder')"
        />
      </div>

      <div class="pane card">
        <header class="pane-head">
          <span class="pane-title">{{ t('xmljson.output') }}</span>
          <div class="pane-actions">
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="conversion.output.length === 0"
              @click="swap"
            >
              ↑ {{ t('xmljson.actions.useAsInput') }}
            </button>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="conversion.output.length === 0"
              @click="copyOutput"
            >
              {{ copied ? t('xmljson.actions.copied') : t('xmljson.actions.copy') }}
            </button>
            <button
              class="btn btn-sm"
              type="button"
              :disabled="conversion.output.length === 0"
              @click="download"
            >
              {{ t('xmljson.actions.download') }}
            </button>
          </div>
        </header>
        <textarea
          v-if="!conversion.error"
          class="editor"
          spellcheck="false"
          readonly
          :value="conversion.output"
          :placeholder="t('xmljson.outputPlaceholder')"
        />
        <p v-else class="error">{{ conversion.error }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.xmljson {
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
.options .row {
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
  flex: 1 1 200px;
}
.field select,
.field input {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.small-input {
  width: 5rem;
}
.text-input {
  max-width: 16rem;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.detected {
  font-size: 0.82rem;
  color: var(--muted);
  margin-left: auto;
  align-self: center;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.groups {
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.85rem;
}
@media (min-width: 700px) {
  .groups {
    grid-template-columns: 1fr 1fr;
  }
}
.group {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 0.6rem 0.85rem 0.85rem;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  min-width: 0;
  transition: opacity 0.15s ease;
}
.group legend {
  padding: 0 0.35rem;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--muted);
}
.group.inactive {
  opacity: 0.55;
}
.chk {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.9rem;
}
.panes {
  display: grid;
  grid-template-columns: 1fr;
  gap: 1rem;
}
@media (min-width: 800px) {
  .panes {
    grid-template-columns: 1fr 1fr;
  }
}
.pane {
  gap: 0.6rem;
  min-width: 0;
}
.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.pane-title {
  font-weight: 600;
  font-size: 0.95rem;
}
.pane-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.editor {
  width: 100%;
  min-height: 18rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.85rem;
  padding: 0.7rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  resize: vertical;
  white-space: pre;
}
.error {
  margin: 0;
  color: #b53a1f;
  font-size: 0.9rem;
  padding: 0.7rem 0.85rem;
  background: var(--bg, #fff);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  min-height: 18rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
