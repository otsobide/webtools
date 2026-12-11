<script setup lang="ts">
/**
 * Chmody.vue
 *
 * Unix permission calculator. One number (`mode`) is the source of
 * truth; the checkbox grid, the octal field and the symbolic field all
 * read and write it. While the user types in one of the two text fields
 * that field shows their raw text (so `75` on the way to `755` isn't
 * rewritten to `075` under the cursor) and only an invalid value is
 * flagged; on blur a valid entry is normalised. Below: presets, the two
 * equivalent chmod commands for a target the user can rename, a
 * plain-language reading of the mode with security warnings, and a
 * umask helper whose results load back into the calculator.
 */
import type { ChmodyClass, ChmodyPerm, ChmodySpecial } from '~/composables/useChmody'
import {
  CHMODY_CLASSES,
  CHMODY_PERMS,
  CHMODY_PRESETS,
  CHMODY_SPECIALS,
} from '~/composables/useChmody'

const { t } = useI18n()
const {
  permBit,
  specialBit,
  formatOctal,
  parseOctal,
  formatSymbolic,
  parseSymbolic,
  parseUmask,
  applyUmask,
  octalCommand,
  symbolicCommand,
  describe,
} = useChmody()

type Field = 'octal' | 'symbolic'
const FIELDS: Field[] = ['octal', 'symbolic']

const LETTERS: Record<ChmodyPerm, string> = { read: 'r', write: 'w', execute: 'x' }
const SPECIAL_LETTERS: Record<ChmodySpecial, string> = { setuid: 's', setgid: 's', sticky: 't' }

const mode = ref(0o644)
const editing = ref<Field | null>(null)
const raw = reactive<Record<Field, string>>({ octal: '', symbolic: '' })
const target = ref('')
const umaskText = ref('022')
const copiedKey = ref<string | null>(null)

const parsers: Record<Field, (s: string) => number | null> = {
  octal: parseOctal,
  symbolic: parseSymbolic,
}

const shown = (field: Field) => {
  if (editing.value === field) return raw[field]
  return field === 'octal' ? formatOctal(mode.value) : formatSymbolic(mode.value)
}

const invalid = (field: Field) =>
  editing.value === field && raw[field].trim() !== '' && parsers[field](raw[field]) === null

const onInput = (field: Field, value: string) => {
  editing.value = field
  raw[field] = value
  const parsed = parsers[field](value)
  if (parsed !== null) mode.value = parsed
}

const onBlur = (field: Field) => {
  if (editing.value === field && (raw[field].trim() === '' || parsers[field](raw[field]) !== null)) {
    editing.value = null
  }
}

const setMode = (value: number) => {
  mode.value = value
  editing.value = null
}

const has = (bit: number) => (mode.value & bit) !== 0
const toggle = (bit: number) => setMode(mode.value ^ bit)

const classDigit = (cls: ChmodyClass) =>
  CHMODY_PERMS.reduce((sum, p) => sum + (has(permBit(cls, p)) ? 4 >> CHMODY_PERMS.indexOf(p) : 0), 0)
const specialDigit = computed(() => mode.value >> 9)

const targetName = computed(() => target.value.trim() || t('chmody.commands.defaultTarget'))
const commands = computed(() => [
  { key: 'octal', text: octalCommand(mode.value, targetName.value) },
  { key: 'symbolic', text: symbolicCommand(mode.value, targetName.value) },
])

const description = computed(() => describe(mode.value))

const umask = computed(() => parseUmask(umaskText.value))
const umaskResults = computed(() => {
  if (umask.value === null) return []
  const { file, dir } = applyUmask(umask.value)
  return [
    { key: 'files', mode: file },
    { key: 'dirs', mode: dir },
  ]
})

const copy = async (key: string, text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null
    }, 1500)
  } catch {
    // silent
  }
}
</script>

<template>
  <div class="chmody">
    <div class="card">
      <div class="fields">
        <label v-for="field in FIELDS" :key="field" class="field">
          <span>{{ t(`chmody.${field}`) }}</span>
          <span class="inline">
            <input
              :value="shown(field)"
              type="text"
              spellcheck="false"
              autocomplete="off"
              :inputmode="field === 'octal' ? 'numeric' : 'text'"
              :maxlength="field === 'octal' ? 4 : 13"
              class="value-input mono"
              :class="{ 'is-err': invalid(field) }"
              :aria-invalid="invalid(field)"
              @input="onInput(field, ($event.target as HTMLInputElement).value)"
              @blur="onBlur(field)"
            />
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              @click="copy(field, field === 'octal' ? formatOctal(mode) : formatSymbolic(mode))"
            >
              {{ copiedKey === field ? t('chmody.actions.copied') : t('chmody.actions.copy') }}
            </button>
          </span>
        </label>
      </div>
      <p v-if="invalid('octal')" class="error">{{ t('chmody.errors.octal') }}</p>
      <p v-if="invalid('symbolic')" class="error">{{ t('chmody.errors.symbolic') }}</p>

      <table class="grid">
        <thead>
          <tr>
            <th />
            <th v-for="p in CHMODY_PERMS" :key="p" scope="col">{{ t(`chmody.perms.${p}`) }}</th>
            <th scope="col" class="digit-col">{{ t('chmody.octal') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="cls in CHMODY_CLASSES" :key="cls">
            <th scope="row">{{ t(`chmody.classes.${cls}`) }}</th>
            <td v-for="p in CHMODY_PERMS" :key="p">
              <label class="bit" :class="{ on: has(permBit(cls, p)) }">
                <input
                  type="checkbox"
                  :checked="has(permBit(cls, p))"
                  :aria-label="`${t(`chmody.classes.${cls}`)}: ${t(`chmody.perms.${p}`)}`"
                  @change="toggle(permBit(cls, p))"
                />
                <span class="mono">{{ LETTERS[p] }}</span>
              </label>
            </td>
            <td class="digit mono">{{ classDigit(cls) }}</td>
          </tr>
          <tr class="specials-row">
            <th scope="row">{{ t('chmody.specialsTitle') }}</th>
            <td v-for="s in CHMODY_SPECIALS" :key="s">
              <label class="bit special" :class="{ on: has(specialBit(s)) }">
                <input type="checkbox" :checked="has(specialBit(s))" @change="toggle(specialBit(s))" />
                <span class="mono">{{ SPECIAL_LETTERS[s] }}</span>
                <span class="bit-name">{{ t(`chmody.specials.${s}`) }}</span>
              </label>
            </td>
            <td class="digit mono">{{ specialDigit }}</td>
          </tr>
        </tbody>
      </table>

      <div class="presets">
        <span class="label">{{ t('chmody.presets.title') }}</span>
        <div class="preset-list">
          <button
            v-for="p in CHMODY_PRESETS"
            :key="p"
            type="button"
            class="preset"
            :class="{ active: mode === p, danger: p === 0o777 }"
            :aria-pressed="mode === p"
            @click="setMode(p)"
          >
            <span class="preset-code mono">{{ formatOctal(p) }}</span>
            <span class="preset-desc">{{ t(`chmody.presets.p${formatOctal(p)}`) }}</span>
          </button>
        </div>
      </div>
    </div>

    <div class="card">
      <header class="head">
        <span class="title">{{ t('chmody.commands.title') }}</span>
      </header>
      <label class="field target">
        <span>{{ t('chmody.commands.target') }}</span>
        <input
          v-model="target"
          type="text"
          spellcheck="false"
          autocomplete="off"
          class="value-input mono"
          :placeholder="t('chmody.commands.defaultTarget')"
        />
      </label>
      <ul class="commands">
        <li v-for="cmd in commands" :key="cmd.key" class="command">
          <code class="mono">{{ cmd.text }}</code>
          <button class="btn btn-ghost btn-sm" type="button" @click="copy(`cmd-${cmd.key}`, cmd.text)">
            {{ copiedKey === `cmd-${cmd.key}` ? t('chmody.actions.copied') : t('chmody.actions.copy') }}
          </button>
        </li>
      </ul>
      <p class="hint">{{ t('chmody.commands.dirNote') }}</p>
    </div>

    <div class="card">
      <header class="head">
        <span class="title">{{ t('chmody.explain.title') }}</span>
      </header>
      <p v-for="w in description.warnings" :key="w" class="warn" role="alert">
        {{ t(`chmody.warnings.${w}`) }}
      </p>
      <dl class="who-list">
        <div v-for="c in description.classes" :key="c.cls" class="who-row">
          <dt>{{ t(`chmody.classes.${c.cls}`) }}</dt>
          <dd :class="{ none: c.combo === 'none' }">{{ t(`chmody.combos.${c.combo}`) }}</dd>
        </div>
      </dl>
      <ul v-if="description.specials.length" class="notes">
        <li v-for="s in description.specials" :key="s">{{ t(`chmody.specialNotes.${s}`) }}</li>
        <li v-for="s in description.inactive" :key="`i-${s}`" class="muted">
          {{ t(`chmody.inactive.${s}`) }}
        </li>
      </ul>
      <ul class="legend">
        <li v-for="p in CHMODY_PERMS" :key="p">
          <span class="mono letter">{{ LETTERS[p] }}</span> {{ t(`chmody.legend.${p}`) }}
        </li>
      </ul>
    </div>

    <div class="card">
      <header class="head">
        <span class="title">{{ t('chmody.umask.title') }}</span>
      </header>
      <label class="field umask-field">
        <span>{{ t('chmody.umask.label') }}</span>
        <input
          v-model="umaskText"
          type="text"
          spellcheck="false"
          autocomplete="off"
          inputmode="numeric"
          maxlength="4"
          class="value-input mono"
          :class="{ 'is-err': umask === null }"
          :aria-invalid="umask === null"
        />
      </label>
      <p v-if="umask === null" class="error">{{ t('chmody.errors.umask') }}</p>
      <ul v-else class="umask-results">
        <li v-for="r in umaskResults" :key="r.key" class="umask-row">
          <span class="umask-label">{{ t(`chmody.umask.${r.key}`) }}</span>
          <code class="mono">{{ formatOctal(r.mode) }}</code>
          <code class="mono">{{ formatSymbolic(r.mode) }}</code>
          <button class="btn btn-ghost btn-sm" type="button" @click="setMode(r.mode)">
            {{ t('chmody.actions.use') }}
          </button>
        </li>
      </ul>
      <p class="hint">{{ t('chmody.umask.hint') }}</p>
    </div>
  </div>
</template>

<style scoped>
.chmody {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.card {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.title {
  font-weight: 600;
  font-size: 0.95rem;
}
.label {
  font-size: 0.85rem;
  color: var(--muted);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.fields {
  display: flex;
  gap: 0.85rem 1.5rem;
  flex-wrap: wrap;
}
.fields .field {
  flex: 1 1 14rem;
}
.inline {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
.value-input {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font-size: 1.05rem;
  min-width: 0;
  width: 100%;
}
.value-input.is-err {
  border-color: #c84a2e;
  background: #fdf1ee;
}
.grid {
  border-collapse: collapse;
  width: 100%;
  max-width: 34rem;
  font-size: 0.9rem;
}
.grid th,
.grid td {
  padding: 0.35rem 0.4rem;
  text-align: center;
  border-bottom: 1px solid var(--border);
}
.grid thead th {
  font-weight: 600;
  color: var(--muted);
  font-size: 0.8rem;
}
.grid tbody th {
  text-align: left;
  font-weight: 600;
  white-space: nowrap;
}
.grid tr:last-child th,
.grid tr:last-child td {
  border-bottom: 0;
}
.specials-row th,
.specials-row td {
  padding-top: 0.6rem;
}
.digit-col,
.digit {
  width: 3.5rem;
}
.digit {
  font-size: 1.2rem;
  font-weight: 700;
  color: var(--accent);
}
.bit {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  min-width: 2.75rem;
  padding: 0.3rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--muted);
  cursor: pointer;
  user-select: none;
}
/* The chip is the visible toggle; the checkbox stays for keyboard and screen readers. */
.bit input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}
.bit.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--ink);
}
.bit .mono {
  font-weight: 700;
  font-size: 1rem;
}
.bit-name {
  font-size: 0.72rem;
  line-height: 1.2;
}
.bit:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.presets {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.preset-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12.5rem, 1fr));
  gap: 0.45rem;
}
.preset {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  text-align: left;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font: inherit;
  color: var(--ink);
  cursor: pointer;
}
.preset:hover {
  border-color: var(--accent);
}
.preset.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.preset-code {
  font-weight: 700;
  min-width: 2.6rem;
}
.preset-desc {
  font-size: 0.8rem;
  color: var(--muted);
}
.preset.danger .preset-code {
  color: #b53a1f;
}
.preset.danger.active {
  border-color: #b53a1f;
  background: #fdf1ee;
}
.target {
  max-width: 24rem;
}
.commands {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.command {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.command code {
  flex: 1;
  min-width: 0;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font-size: 0.9rem;
  overflow-wrap: anywhere;
  user-select: all;
}
.who-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.who-row {
  display: grid;
  grid-template-columns: 8rem 1fr;
  gap: 0.5rem;
}
.who-row dt {
  font-weight: 600;
}
.who-row dd {
  margin: 0;
}
.who-row dd.none {
  color: var(--muted);
}
.notes,
.legend {
  margin: 0;
  padding-left: 1.1rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.9rem;
}
.legend {
  list-style: none;
  padding: 0.65rem 0 0;
  border-top: 1px solid var(--border);
  font-size: 0.82rem;
  color: var(--muted);
}
.letter {
  display: inline-block;
  width: 1.2rem;
  font-weight: 700;
  color: var(--ink);
}
.muted {
  color: var(--muted);
}
.warn {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border: 1px solid #e3b3a5;
  border-radius: 6px;
  background: #fdf1ee;
  color: #b53a1f;
  font-size: 0.9rem;
}
.umask-field {
  max-width: 10rem;
}
.umask-results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.umask-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}
.umask-label {
  min-width: 9rem;
  font-weight: 600;
  font-size: 0.9rem;
}
.umask-row code {
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.error {
  margin: 0;
  color: #b53a1f;
  font-size: 0.85rem;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
  white-space: nowrap;
  flex-shrink: 0;
}
@media (max-width: 560px) {
  .grid th,
  .grid td {
    padding: 0.3rem 0.15rem;
  }
  .who-row {
    grid-template-columns: 1fr;
    gap: 0;
  }
  .umask-label {
    flex-basis: 100%;
  }
}
</style>
