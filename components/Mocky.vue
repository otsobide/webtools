<script setup lang="ts">
/**
 * Mocky.vue
 *
 * Column editor (add, remove, reorder, rename, pick a type and its
 * options, percentage of empty cells), generation options (row count,
 * seed with a 🎲 reroll, region for names and places) and an output
 * panel with JSON, CSV or SQL INSERT, copy and download.
 *
 * The preview only generates and serialises the first rows, which is
 * cheap enough to follow every keystroke and, thanks to per-column
 * streams in `useMocky`, is exactly the start of the full output. The
 * full table is built only on copy or download. Large tables can only
 * be downloaded: pushing tens of megabytes through the clipboard stalls
 * the browser.
 */
import type {
  MockyColumn,
  MockyDialect,
  MockyFieldType,
  MockyFormat,
  MockyRegion,
  MockyTable,
} from '~/composables/useMocky'
import { MOCKY_FIELD_GROUPS, MOCKY_MAX_ROWS } from '~/composables/useMocky'
import { randomSeed } from '~/composables/useRandy'

const { t, locale } = useI18n()
const { defaultName, columnDefaults, validate, generate, toJson, toCsv, toSql } = useMocky()

const PREVIEW_ROWS = 50
const COPY_LIMIT = 10000

const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

const makeColumn = (type: MockyFieldType, overrides: Partial<MockyColumn> = {}): MockyColumn => ({
  id: makeId(),
  ...columnDefaults(type),
  ...overrides,
})

const exampleColumns = (): MockyColumn[] => [
  makeColumn('rowNumber'),
  makeColumn('firstName'),
  makeColumn('lastName'),
  makeColumn('email'),
  makeColumn('phone'),
  makeColumn('city'),
  makeColumn('date', { name: 'birth_date', from: '1950-01-01', to: '2005-12-31' }),
  makeColumn('boolean'),
]

const columns = ref<MockyColumn[]>(exampleColumns())
const rows = ref<number | string>(100)
const seed = ref('cervantic')
const region = ref<MockyRegion>(locale.value === 'es' ? 'es' : 'en')
const format = ref<MockyFormat>('json')
const delimiter = ref<',' | ';' | '\t'>(',')
const tableName = ref('people')
const dialect = ref<MockyDialect>('postgres')

const busy = ref(false)
const copied = ref(false)
const actionError = ref<string | null>(null)

const formats: MockyFormat[] = ['json', 'csv', 'sql']
const delimiters: { value: ',' | ';' | '\t'; key: string }[] = [
  { value: ',', key: 'comma' },
  { value: ';', key: 'semicolon' },
  { value: '\t', key: 'tab' },
]
const dialects: MockyDialect[] = ['postgres', 'mysql', 'sqlserver']
const regions: MockyRegion[] = ['es', 'en']

const rowCount = computed(() => {
  const n = Math.trunc(Number(rows.value))
  return Number.isFinite(n) ? Math.max(1, Math.min(MOCKY_MAX_ROWS, n)) : 1
})

const error = computed(() => {
  const e = validate(columns.value)
  if (!e) return null
  if (e.code === 'noColumns') return t('mocky.errors.noColumns')
  return t(`mocky.errors.${e.code}`, { column: e.column })
})

const serialize = (table: MockyTable): string => {
  if (format.value === 'json') return toJson(table)
  if (format.value === 'csv') return toCsv(table, delimiter.value)
  return toSql(table, tableName.value, dialect.value)
}

const previewRows = computed(() => Math.min(rowCount.value, PREVIEW_ROWS))

const previewText = computed(() => {
  if (error.value) return ''
  return serialize(generate(columns.value, previewRows.value, seed.value, region.value))
})

const canCopy = computed(() => !error.value && rowCount.value <= COPY_LIMIT)

const fullText = (): string => {
  if (rowCount.value <= PREVIEW_ROWS) return previewText.value
  return serialize(generate(columns.value, rowCount.value, seed.value, region.value))
}

const optionKind = (type: MockyFieldType): string | null => {
  if (type === 'integer' || type === 'decimal' || type === 'rowNumber' || type === 'list') return type
  if (type === 'date' || type === 'datetime') return 'dates'
  return null
}

const changeType = (col: MockyColumn, type: MockyFieldType) => {
  const fresh = columnDefaults(type)
  const keepName = col.name.trim() !== '' && col.name !== defaultName(col.type)
  Object.assign(col, fresh, { name: keepName ? col.name : fresh.name, blank: col.blank })
}

const onTypeChange = (col: MockyColumn, event: Event) => {
  changeType(col, (event.target as HTMLSelectElement).value as MockyFieldType)
}

const addColumn = () => {
  columns.value.push(makeColumn('fullName'))
}

const removeColumn = (id: string) => {
  columns.value = columns.value.filter((c) => c.id !== id)
}

const move = (index: number, delta: number) => {
  const target = index + delta
  if (target < 0 || target >= columns.value.length) return
  const list = [...columns.value]
  ;[list[index], list[target]] = [list[target], list[index]]
  columns.value = list
}

const resetColumns = () => {
  columns.value = exampleColumns()
}

const rerollSeed = () => {
  seed.value = randomSeed()
}

// Let the busy label paint before a long synchronous generation.
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 30))

const copy = async () => {
  if (!canCopy.value) return
  actionError.value = null
  try {
    busy.value = true
    await nextFrame()
    await navigator.clipboard.writeText(fullText())
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    actionError.value = t('mocky.errors.clipboard')
  } finally {
    busy.value = false
  }
}

const download = async () => {
  if (error.value) return
  actionError.value = null
  busy.value = true
  await nextFrame()
  try {
    const mime = { json: 'application/json', csv: 'text/csv', sql: 'application/sql' }[format.value]
    const blob = new Blob([fullText()], { type: `${mime};charset=utf-8` })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mocky.${format.value}`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch {
    actionError.value = t('mocky.errors.generate')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="mocky">
    <div class="card">
      <header class="head">
        <span class="title">{{ t('mocky.columns.title') }} ({{ columns.length }})</span>
        <div class="actions">
          <button type="button" class="btn btn-ghost btn-sm" @click="resetColumns">
            {{ t('mocky.columns.reset') }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="addColumn">
            + {{ t('mocky.columns.add') }}
          </button>
        </div>
      </header>

      <p v-if="columns.length === 0" class="empty">{{ t('mocky.errors.noColumns') }}</p>
      <ul v-else class="col-list">
        <li v-for="(col, i) in columns" :key="col.id" class="col-item">
          <div class="col-main">
            <div class="move">
              <button
                type="button"
                class="btn-icon"
                :disabled="i === 0"
                :title="t('mocky.columns.up')"
                :aria-label="t('mocky.columns.up')"
                @click="move(i, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn-icon"
                :disabled="i === columns.length - 1"
                :title="t('mocky.columns.down')"
                :aria-label="t('mocky.columns.down')"
                @click="move(i, 1)"
              >
                ↓
              </button>
            </div>
            <input
              v-model="col.name"
              type="text"
              class="name-input mono"
              spellcheck="false"
              autocomplete="off"
              :placeholder="defaultName(col.type)"
              :aria-label="t('mocky.columns.name')"
            />
            <select
              class="type-select"
              :value="col.type"
              :aria-label="t('mocky.columns.type')"
              @change="onTypeChange(col, $event)"
            >
              <optgroup v-for="g in MOCKY_FIELD_GROUPS" :key="g.id" :label="t(`mocky.groups.${g.id}`)">
                <option v-for="type in g.types" :key="type" :value="type">
                  {{ t(`mocky.types.${type}`) }}
                </option>
              </optgroup>
            </select>
            <label class="blank" :title="t('mocky.columns.blankHint')">
              <input v-model.number="col.blank" type="number" min="0" max="100" step="5" />
              <span>{{ t('mocky.columns.blank') }}</span>
            </label>
            <button
              type="button"
              class="btn-icon"
              :title="t('mocky.columns.remove')"
              :aria-label="t('mocky.columns.remove')"
              @click="removeColumn(col.id)"
            >
              ×
            </button>
          </div>

          <div v-if="optionKind(col.type)" class="col-options">
            <template v-if="col.type === 'rowNumber'">
              <label class="opt">
                <span>{{ t('mocky.options.start') }}</span>
                <input v-model.number="col.min" type="number" step="1" />
              </label>
            </template>
            <template v-else-if="col.type === 'integer' || col.type === 'decimal'">
              <label class="opt">
                <span>{{ t('mocky.options.min') }}</span>
                <input v-model.number="col.min" type="number" step="any" />
              </label>
              <label class="opt">
                <span>{{ t('mocky.options.max') }}</span>
                <input v-model.number="col.max" type="number" step="any" />
              </label>
              <label v-if="col.type === 'decimal'" class="opt">
                <span>{{ t('mocky.options.decimals') }}</span>
                <input v-model.number="col.decimals" type="number" min="0" max="10" />
              </label>
            </template>
            <template v-else-if="col.type === 'date' || col.type === 'datetime'">
              <label class="opt">
                <span>{{ t('mocky.options.from') }}</span>
                <input v-model="col.from" type="date" />
              </label>
              <label class="opt">
                <span>{{ t('mocky.options.to') }}</span>
                <input v-model="col.to" type="date" />
              </label>
              <span v-if="col.type === 'datetime'" class="hint">{{ t('mocky.options.utc') }}</span>
            </template>
            <label v-else-if="col.type === 'list'" class="opt grow">
              <span>{{ t('mocky.options.values') }}</span>
              <textarea
                v-model="col.list"
                rows="3"
                class="mono"
                spellcheck="false"
                :placeholder="t('mocky.options.valuesPlaceholder')"
              />
            </label>
          </div>
        </li>
      </ul>
    </div>

    <div class="card">
      <div class="row">
        <label class="field">
          <span>{{ t('mocky.settings.rows') }}</span>
          <input v-model="rows" type="number" min="1" :max="MOCKY_MAX_ROWS" step="1" class="rows-input" />
        </label>
        <div class="field grow">
          <label for="mocky-seed">{{ t('mocky.settings.seed') }}</label>
          <div class="seed-input">
            <input
              id="mocky-seed"
              v-model="seed"
              type="text"
              class="mono"
              spellcheck="false"
              autocomplete="off"
            />
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :title="t('mocky.settings.reroll')"
              :aria-label="t('mocky.settings.reroll')"
              @click="rerollSeed"
            >
              🎲
            </button>
          </div>
        </div>
        <label class="field">
          <span>{{ t('mocky.settings.region') }}</span>
          <select v-model="region">
            <option v-for="r in regions" :key="r" :value="r">{{ t(`mocky.regions.${r}`) }}</option>
          </select>
        </label>
      </div>
      <p class="hint">{{ t('mocky.settings.hint', { max: MOCKY_MAX_ROWS.toLocaleString(locale) }) }}</p>

      <div class="tabs" role="tablist">
        <button
          v-for="f in formats"
          :key="f"
          type="button"
          role="tab"
          class="tab"
          :class="{ active: format === f }"
          :aria-selected="format === f"
          @click="format = f"
        >
          {{ t(`mocky.formats.${f}`) }}
        </button>
      </div>
      <div v-if="format === 'csv'" class="row">
        <label class="field">
          <span>{{ t('mocky.csv.delimiter') }}</span>
          <select v-model="delimiter">
            <option v-for="d in delimiters" :key="d.key" :value="d.value">{{ t(`mocky.csv.${d.key}`) }}</option>
          </select>
        </label>
      </div>
      <div v-else-if="format === 'sql'" class="row">
        <label class="field grow">
          <span>{{ t('mocky.sql.table') }}</span>
          <input v-model="tableName" type="text" class="mono" spellcheck="false" autocomplete="off" placeholder="mock_data" />
        </label>
        <label class="field">
          <span>{{ t('mocky.sql.dialect') }}</span>
          <select v-model="dialect">
            <option v-for="d in dialects" :key="d" :value="d">{{ t(`mocky.sql.dialects.${d}`) }}</option>
          </select>
        </label>
      </div>
    </div>

    <div class="card">
      <header class="head">
        <span class="title">{{ t('mocky.output.title') }}</span>
        <div class="actions">
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="!canCopy || busy"
            @click="copy"
          >
            {{ copied ? t('mocky.output.copied') : t('mocky.output.copy') }}
          </button>
          <button type="button" class="btn btn-sm" :disabled="!!error || busy" @click="download">
            {{ busy ? t('mocky.output.generating') : t('mocky.output.download') }}
          </button>
        </div>
      </header>
      <p v-if="error" class="error">{{ error }}</p>
      <template v-else>
        <pre class="output mono">{{ previewText }}</pre>
        <p v-if="rowCount > previewRows" class="hint">
          {{ t('mocky.output.preview', { shown: previewRows, total: rowCount.toLocaleString(locale) }) }}
        </p>
        <p v-if="rowCount > COPY_LIMIT" class="warn">
          {{ t('mocky.output.downloadOnly', { limit: COPY_LIMIT.toLocaleString(locale) }) }}
        </p>
      </template>
      <p v-if="actionError" class="error">{{ actionError }}</p>
    </div>

    <div class="card note">
      <span class="title">{{ t('mocky.safety.title') }}</span>
      <ul class="safety">
        <li>{{ t('mocky.safety.email') }}</li>
        <li>{{ t('mocky.safety.phone') }}</li>
        <li>{{ t('mocky.safety.ip') }}</li>
        <li>{{ t('mocky.safety.names') }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.mocky {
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
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.title {
  font-weight: 600;
  font-size: 0.95rem;
}
.actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.empty {
  margin: 0;
  color: var(--muted);
  font-size: 0.9rem;
}
.col-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.col-item {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.5rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg, #fff);
}
.col-main {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}
.move {
  display: inline-flex;
  gap: 0.2rem;
}
.name-input {
  flex: 1 1 9rem;
  min-width: 0;
  padding: 0.4rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  font-size: 0.88rem;
}
.type-select {
  flex: 1 1 11rem;
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  font: inherit;
  font-size: 0.88rem;
}
.blank {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.8rem;
  color: var(--muted);
  white-space: nowrap;
}
.blank input {
  width: 3.8rem;
  padding: 0.35rem 0.4rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  font: inherit;
  font-size: 0.85rem;
}
.btn-icon {
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 6px;
  width: 1.8rem;
  height: 1.8rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 0.95rem;
  line-height: 1;
  color: var(--ink);
}
.btn-icon:hover:not(:disabled) {
  border-color: var(--accent);
}
.btn-icon:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.col-options {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem 0.75rem;
  padding-left: 4.2rem;
}
@media (max-width: 600px) {
  .col-options {
    padding-left: 0;
  }
}
.opt {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.8rem;
  color: var(--muted);
}
.opt.grow {
  flex: 1 1 100%;
}
.opt input,
.opt textarea {
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  font: inherit;
  font-size: 0.85rem;
  color: var(--ink);
}
.opt input[type='number'] {
  width: 7rem;
}
.opt textarea {
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.row {
  display: flex;
  gap: 0.85rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.field.grow {
  flex: 1 1 14rem;
}
.field input[type='text'],
.field input[type='number'],
.field select {
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.rows-input {
  width: 8rem;
}
.seed-input {
  display: flex;
  gap: 0.4rem;
}
.seed-input input {
  flex: 1;
  min-width: 0;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.tabs {
  display: flex;
  gap: 0.3rem;
}
.tab {
  flex: 1;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
  cursor: pointer;
  color: var(--ink);
}
.tab.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.output {
  margin: 0;
  padding: 0.85rem;
  background: var(--bg, #fff);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: auto;
  white-space: pre;
  font-size: 0.82rem;
  line-height: 1.5;
  max-height: 26rem;
}
.error {
  margin: 0;
  color: #b53a1f;
  font-size: 0.9rem;
}
.warn {
  margin: 0;
  font-size: 0.82rem;
  color: #b58300;
}
.note {
  background: #eef5ea;
  border-color: #cfe1c6;
}
.safety {
  margin: 0;
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.88rem;
  line-height: 1.5;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
