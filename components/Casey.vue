<script setup lang="ts">
/**
 * Casey.vue
 *
 * One input textarea and every case format rendered at once, each with
 * its own copy button. Options: the case rules locale and whether each
 * line is converted on its own. The locale selector only lists the
 * languages whose case rules actually differ (see `useCasey`), named
 * with `Intl.DisplayNames` in the UI language, and starts on the UI
 * language when it is one of them, otherwise on plain Unicode rules.
 */
import type { CaseFormat } from '~/composables/useCasey'
import { CASE_FORMATS, CASE_LOCALES } from '~/composables/useCasey'

const { t, locale } = useI18n()
const { convertCase } = useCasey()

const input = ref('')
const perLine = ref(true)
const caseLocale = ref<string>(
  (CASE_LOCALES as readonly string[]).includes(locale.value) ? locale.value : '',
)
const copiedFormat = ref<CaseFormat | null>(null)

const localeName = (code: string): string => {
  try {
    return new Intl.DisplayNames([locale.value], { type: 'language' }).of(code) ?? code
  } catch {
    return code
  }
}

const localeOptions = computed(() =>
  CASE_LOCALES.filter((code) => code !== '').map((code) => ({ code, name: localeName(code) })),
)

const outputs = computed(() => {
  const opts = { locale: caseLocale.value, perLine: perLine.value }
  return Object.fromEntries(
    CASE_FORMATS.map((f) => [f, convertCase(input.value, f, opts)]),
  ) as Record<CaseFormat, string>
})

const copy = async (format: CaseFormat) => {
  const value = outputs.value[format]
  if (value.length === 0) return
  try {
    await navigator.clipboard.writeText(value)
    copiedFormat.value = format
    setTimeout(() => {
      if (copiedFormat.value === format) copiedFormat.value = null
    }, 1500)
  } catch {
    // silent
  }
}

const loadExample = () => {
  input.value = [
    'The quick brown fox jumps over the lazy dog',
    'XMLHttpRequest userID parse2JSON',
    'Ça va? Très bien, señor Muñoz. Ελλάδα και Москва',
  ].join('\n')
}

const clear = () => {
  input.value = ''
}
</script>

<template>
  <div class="casey">
    <div class="card">
      <header class="head">
        <span class="title">{{ t('casey.input') }}</span>
        <div class="actions">
          <button class="btn btn-ghost btn-sm" type="button" @click="loadExample">
            {{ t('casey.actions.example') }}
          </button>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="input.length === 0"
            @click="clear"
          >
            {{ t('casey.actions.clear') }}
          </button>
        </div>
      </header>
      <textarea
        v-model="input"
        class="editor"
        rows="5"
        spellcheck="false"
        :placeholder="t('casey.inputPlaceholder')"
      />
      <div class="options">
        <label class="field">
          <span>{{ t('casey.locale.label') }}</span>
          <select v-model="caseLocale">
            <option value="">{{ t('casey.locale.standard') }}</option>
            <option v-for="opt in localeOptions" :key="opt.code" :value="opt.code">
              {{ opt.name }}
            </option>
          </select>
        </label>
        <label class="chk">
          <input v-model="perLine" type="checkbox" />
          <span>{{ t('casey.perLine') }}</span>
        </label>
      </div>
      <p class="hint">{{ t('casey.locale.hint') }}</p>
    </div>

    <div class="card">
      <header class="head">
        <span class="title">{{ t('casey.results') }}</span>
      </header>
      <ul class="format-list">
        <li v-for="format in CASE_FORMATS" :key="format" class="format-row">
          <span class="format-label mono">{{ t(`casey.formats.${format}`) }}</span>
          <pre
            class="value mono"
            :class="{ empty: outputs[format].length === 0 }"
          >{{ outputs[format] || '—' }}</pre>
          <button
            class="btn btn-ghost btn-sm"
            type="button"
            :disabled="outputs[format].length === 0"
            @click="copy(format)"
          >
            {{ copiedFormat === format ? t('casey.actions.copied') : t('casey.actions.copy') }}
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.casey {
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
.editor {
  width: 100%;
  min-height: 8rem;
  font: inherit;
  font-size: 0.95rem;
  padding: 0.7rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  resize: vertical;
}
.options {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.85rem 1.5rem;
}
.field select {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  min-width: 14rem;
}
.chk {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.9rem;
  padding-bottom: 0.45rem;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.format-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.format-row {
  display: grid;
  grid-template-columns: 9.5rem 1fr auto;
  gap: 0.5rem;
  align-items: start;
}
@media (max-width: 700px) {
  .format-row {
    grid-template-columns: 1fr auto;
  }
  .format-label {
    grid-column: 1 / -1;
    text-align: left;
  }
}
.format-label {
  background: var(--bg, #fff);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 0.45rem 0.65rem;
  font-weight: 600;
  font-size: 0.8rem;
  text-align: center;
  overflow-wrap: anywhere;
}
.value {
  margin: 0;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg, #fff);
  font-size: 0.85rem;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 10rem;
  overflow: auto;
  min-height: 2.1rem;
}
.value.empty {
  color: var(--muted);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
