<script setup lang="ts">
/**
 * Padlock.vue
 *
 * Encrypt / Decrypt toggle. Encrypt takes text or a file plus a
 * password typed twice (show/hide, strength hint) and returns either a
 * `PADLOCK:` text to copy or a `.padlock` file to download under a
 * random, editable name. Decrypt takes a pasted message or a dropped
 * file, lets `usePadlock.decrypt` work out which it is, and shows the
 * text or offers the original file back under its original name.
 * Dropping a file anywhere on the input card works in both modes.
 */
import type { PadlockErrorCode } from '~/composables/usePadlock'
import {
  PADLOCK_ERROR_CODES,
  PADLOCK_ITERATIONS,
  PADLOCK_MAX_BYTES,
} from '~/composables/usePadlock'

const { t, locale } = useI18n()
const { encryptText, encryptFile, decrypt, strength, suggestName } = usePadlock()

type Mode = 'encrypt' | 'decrypt'
type Result =
  | { kind: 'armored'; text: string }
  | { kind: 'encrypted'; blob: Blob }
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; type: string; blob: Blob }

const MODES: Mode[] = ['encrypt', 'decrypt']
const SOURCES = ['text', 'file'] as const

const mode = ref<Mode>('encrypt')
const source = ref<(typeof SOURCES)[number]>('text')
const plainText = ref('')
const plainFile = shallowRef<File | null>(null)
const cipherText = ref('')
const cipherFile = shallowRef<File | null>(null)
const password = ref('')
const confirmation = ref('')
const showPassword = ref(false)
const outputName = ref('')
const result = shallowRef<Result | null>(null)
const busy = ref(false)
const errorMessage = ref<string | null>(null)
const copied = ref(false)
const isDragging = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const maxLabel = `${PADLOCK_MAX_BYTES / 1024 / 1024} MB`

const iterationsLabel = computed(() =>
  new Intl.NumberFormat(locale.value).format(PADLOCK_ITERATIONS),
)

const currentFile = computed(() => (mode.value === 'encrypt' ? plainFile.value : cipherFile.value))

const bucket = computed(() => (password.value ? strength(password.value) : null))
const mismatch = computed(
  () => confirmation.value.length > 0 && confirmation.value !== password.value,
)

const canRun = computed(() => {
  if (busy.value || !password.value) return false
  if (mode.value === 'decrypt') return !!cipherFile.value || cipherText.value.trim().length > 0
  if (confirmation.value !== password.value) return false
  return source.value === 'text' ? plainText.value.length > 0 : !!plainFile.value
})

// Any change to the inputs makes a shown result stale, including one
// still being computed: `run` drops its result if the generation moved.
let generation = 0
watch([mode, source, plainText, plainFile, cipherText, cipherFile, password, confirmation], () => {
  generation++
  result.value = null
  errorMessage.value = null
  copied.value = false
})

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

const describeError = (err: unknown) => {
  const code = (err as Error)?.message as PadlockErrorCode
  return PADLOCK_ERROR_CODES.includes(code)
    ? t(`padlock.errors.${code}`, { max: maxLabel })
    : t('padlock.errors.generic')
}

const takeFile = (file: File) => {
  errorMessage.value = null
  if (mode.value === 'decrypt') {
    cipherFile.value = file
    return
  }
  if (file.size > PADLOCK_MAX_BYTES) {
    errorMessage.value = t('padlock.errors.tooLarge', { max: maxLabel })
    return
  }
  source.value = 'file'
  plainFile.value = file
  outputName.value = suggestName()
}

const onDrop = (event: DragEvent) => {
  isDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file && !busy.value) takeFile(file)
}

const onSelect = (event: Event) => {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (file) takeFile(file)
  target.value = ''
}

const pickFile = () => {
  if (!busy.value) fileInput.value?.click()
}

const clearFile = () => {
  if (mode.value === 'decrypt') cipherFile.value = null
  else plainFile.value = null
}

const run = async () => {
  if (!canRun.value) return
  if (!globalThis.crypto?.subtle) {
    errorMessage.value = t('padlock.errors.noCrypto')
    return
  }
  busy.value = true
  errorMessage.value = null
  const gen = generation
  try {
    let next: Result
    if (mode.value === 'encrypt') {
      next =
        source.value === 'text'
          ? { kind: 'armored', text: await encryptText(plainText.value, password.value) }
          : { kind: 'encrypted', blob: await encryptFile(plainFile.value!, password.value) }
    } else {
      const payload = await decrypt(cipherFile.value ?? cipherText.value, password.value)
      next =
        payload.kind === 'text'
          ? payload
          : {
              kind: 'file',
              name: payload.name,
              type: payload.type,
              blob: new Blob([payload.data], { type: payload.type }),
            }
    }
    if (gen === generation) result.value = next
  } catch (err) {
    if (gen === generation) errorMessage.value = describeError(err)
  } finally {
    busy.value = false
  }
}

const copy = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    errorMessage.value = t('padlock.errors.clipboard')
  }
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

const download = () => {
  const r = result.value
  if (r?.kind === 'file') {
    save(r.blob, r.name || 'padlock-file')
  } else if (r?.kind === 'encrypted') {
    let name = outputName.value.trim() || suggestName()
    if (!/\.[^./\\]+$/.test(name)) name += '.padlock'
    save(r.blob, name)
  }
}

const switchMode = (next: Mode) => {
  mode.value = next
  isDragging.value = false
}
</script>

<template>
  <div class="padlock">
    <div class="mode-toggle" role="tablist">
      <button
        v-for="m in MODES"
        :key="m"
        type="button"
        role="tab"
        :aria-selected="mode === m"
        class="mode-btn"
        :class="{ active: mode === m }"
        :disabled="busy"
        @click="switchMode(m)"
      >
        {{ t(`padlock.mode.${m}`) }}
      </button>
    </div>

    <div class="card" @dragover.prevent @drop.prevent="onDrop">
      <template v-if="mode === 'encrypt'">
        <div class="mode-toggle small" role="tablist">
          <button
            v-for="s in SOURCES"
            :key="s"
            type="button"
            role="tab"
            :aria-selected="source === s"
            class="mode-btn"
            :class="{ active: source === s }"
            :disabled="busy"
            @click="source = s"
          >
            {{ t(`padlock.source.${s}`) }}
          </button>
        </div>
        <textarea
          v-if="source === 'text'"
          v-model="plainText"
          class="text-input"
          rows="6"
          :placeholder="t('padlock.encrypt.textPlaceholder')"
          :aria-label="t('padlock.encrypt.textPlaceholder')"
        />
      </template>
      <textarea
        v-else-if="!cipherFile"
        v-model="cipherText"
        class="text-input mono"
        rows="5"
        spellcheck="false"
        autocomplete="off"
        :placeholder="t('padlock.decrypt.textPlaceholder')"
        :aria-label="t('padlock.decrypt.textPlaceholder')"
      />

      <template v-if="mode === 'decrypt' || source === 'file'">
        <div
          v-if="!currentFile"
          class="dropzone"
          :class="{ 'is-over': isDragging }"
          role="button"
          tabindex="0"
          @click="pickFile"
          @keydown.enter.prevent="pickFile"
          @keydown.space.prevent="pickFile"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
        >
          <p>{{ mode === 'encrypt' ? t('padlock.encrypt.dropzone') : t('padlock.decrypt.dropzone') }}</p>
        </div>
        <div v-else class="file-row">
          <div class="file-meta">
            <span class="file-name" :title="currentFile.name">{{ currentFile.name }}</span>
            <span class="file-size">{{ formatBytes(currentFile.size) }}</span>
          </div>
          <button class="btn btn-ghost btn-sm" type="button" :disabled="busy" @click="clearFile">
            {{ t('padlock.change') }}
          </button>
        </div>
        <input ref="fileInput" type="file" hidden @change="onSelect" />
      </template>

      <p v-if="mode === 'encrypt' && source === 'file'" class="hint">
        {{ t('padlock.encrypt.sizeNote', { max: maxLabel }) }}
      </p>
    </div>

    <form class="card" @submit.prevent="run">
      <div class="field">
        <label for="padlock-password">{{ t('padlock.password') }}</label>
        <div class="password-row">
          <input
            id="padlock-password"
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            :autocomplete="mode === 'encrypt' ? 'new-password' : 'off'"
            spellcheck="false"
            class="password-input"
          />
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :aria-pressed="showPassword"
            @click="showPassword = !showPassword"
          >
            {{ showPassword ? t('padlock.hide') : t('padlock.show') }}
          </button>
        </div>
      </div>

      <template v-if="mode === 'encrypt'">
        <div v-if="bucket" class="strength">
          <span>{{ t('padlock.strength.label', { level: t(`padlock.strength.${bucket}`) }) }}</span>
          <span class="strength-bar" :class="`bar-${bucket}`" />
        </div>
        <div class="field">
          <label for="padlock-confirm">{{ t('padlock.confirm') }}</label>
          <input
            id="padlock-confirm"
            v-model="confirmation"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="new-password"
            spellcheck="false"
            class="password-input"
          />
        </div>
        <p v-if="mismatch" class="error">{{ t('padlock.mismatch') }}</p>
        <p class="warning">{{ t('padlock.warning') }}</p>
      </template>

      <div class="actions">
        <span v-if="mode === 'encrypt'" class="hint">
          {{ t('padlock.algorithm', { iterations: iterationsLabel }) }}
        </span>
        <button class="btn" type="submit" :disabled="!canRun">
          <template v-if="mode === 'encrypt'">
            {{ busy ? t('padlock.actions.encrypting') : t('padlock.actions.encrypt') }}
          </template>
          <template v-else>
            {{ busy ? t('padlock.actions.decrypting') : t('padlock.actions.decrypt') }}
          </template>
        </button>
      </div>
    </form>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>

    <div v-if="result" class="card result">
      <template v-if="result.kind === 'armored' || result.kind === 'text'">
        <h2 class="result-title">
          {{ result.kind === 'armored' ? t('padlock.result.armored') : t('padlock.result.text') }}
        </h2>
        <textarea
          class="text-input"
          :class="{ mono: result.kind === 'armored' }"
          :value="result.text"
          readonly
          rows="6"
          :aria-label="result.kind === 'armored' ? t('padlock.result.armored') : t('padlock.result.text')"
        />
        <div class="actions">
          <span v-if="result.kind === 'armored'" class="hint">{{ t('padlock.result.shareHint') }}</span>
          <button class="btn btn-ghost btn-sm" type="button" @click="copy(result.text)">
            {{ copied ? t('padlock.actions.copied') : t('padlock.actions.copy') }}
          </button>
        </div>
      </template>

      <template v-else-if="result.kind === 'encrypted'">
        <h2 class="result-title">{{ t('padlock.result.encrypted') }}</h2>
        <label class="field">
          <span>{{ t('padlock.result.fileName') }}</span>
          <input v-model="outputName" type="text" spellcheck="false" class="name-input mono" />
        </label>
        <p class="hint">{{ t('padlock.result.fileNameHint') }}</p>
        <div class="actions">
          <span class="hint">{{ t('padlock.result.shareHint') }}</span>
          <button class="btn" type="button" @click="download">
            {{ t('padlock.actions.download') }} ({{ formatBytes(result.blob.size) }})
          </button>
        </div>
      </template>

      <template v-else>
        <h2 class="result-title">{{ t('padlock.result.file') }}</h2>
        <div class="file-row">
          <div class="file-meta">
            <span class="file-name" :title="result.name">{{ result.name }}</span>
            <span class="file-size">
              {{ formatBytes(result.blob.size) }}<template v-if="result.type"> · {{ result.type }}</template>
            </span>
          </div>
          <button class="btn" type="button" @click="download">
            {{ t('padlock.actions.download') }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.padlock {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.card {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
.mode-toggle {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  padding: 2px;
  align-self: flex-start;
}
.mode-btn {
  border: 0;
  background: transparent;
  padding: 0.3rem 0.95rem;
  font: inherit;
  font-size: 0.85rem;
  color: var(--muted);
  cursor: pointer;
  border-radius: 999px;
}
.mode-btn.active {
  background: var(--accent);
  color: #fff;
}
.mode-btn:disabled {
  cursor: not-allowed;
}
.mode-toggle.small {
  background: var(--bg);
}
.mode-toggle.small .mode-btn {
  padding: 0.2rem 0.8rem;
  font-size: 0.8rem;
}
.text-input {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  padding: 0.75rem;
  font: inherit;
  font-size: 0.9rem;
  resize: vertical;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.82rem;
  word-break: break-all;
}
.dropzone p {
  margin: 0;
}
.file-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.65rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}
.file-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.file-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.file-size {
  font-size: 0.78rem;
  color: var(--muted);
}
.password-row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}
.password-input,
.name-input {
  flex: 1;
  min-width: 0;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  font: inherit;
}
.strength {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.85rem;
}
.strength-bar {
  display: inline-block;
  width: 90px;
  height: 6px;
  background: var(--border);
  border-radius: 3px;
  position: relative;
  overflow: hidden;
}
.strength-bar::after {
  content: '';
  position: absolute;
  inset: 0;
  transform-origin: left;
}
.bar-weak::after { transform: scaleX(0.25); background: #c44; }
.bar-fair::after { transform: scaleX(0.5); background: #d9a23a; }
.bar-good::after { transform: scaleX(0.75); background: #6c8c4a; }
.bar-strong::after { transform: scaleX(1); background: #4c8c4a; }
.warning {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: var(--radius);
  background: var(--accent-soft);
  font-size: 0.85rem;
}
.actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.actions .btn {
  margin-left: auto;
}
.result-title {
  margin: 0;
  font-size: 1rem;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.error {
  color: #b53a1f;
  margin: 0;
}
form .error {
  font-size: 0.85rem;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
