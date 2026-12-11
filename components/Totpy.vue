<script setup lang="ts">
/**
 * Totpy.vue
 *
 * Two modes. Codes: paste a Base32 secret (with algorithm, digits and
 * period pickers) or an otpauth URI (whose own parameters are shown
 * instead). Create: a random secret plus issuer, account, algorithm,
 * digits and period, turned into an otpauth URI and its QR code. Both
 * feed the same panel: the current code with a countdown ring, and the
 * previous and next codes, so clock skew between devices is easy to
 * spot. A 250 ms ticker drives the ring; codes are only recomputed
 * when the time step or the account changes.
 */
import type { TotpyAccount, TotpyAlgorithm, TotpyErrorCode } from '~/composables/useTotpy'
import {
  TOTPY_ALGORITHMS,
  TOTPY_DIGITS,
  TOTPY_ERROR_CODES,
  TOTPY_MAX_PERIOD,
} from '~/composables/useTotpy'

const { t } = useI18n()
const { decodeSecret, normalizeSecret, parseUri, hotp, counterAt, randomSecret, buildUri, qrSvg } =
  useTotpy()

type Mode = 'codes' | 'create'
const MODES: Mode[] = ['codes', 'create']
/** Radius of the countdown ring in its 44×44 viewBox. */
const RING_R = 19
const RING_C = 2 * Math.PI * RING_R

const mode = ref<Mode>('codes')
const input = ref('')
const algorithm = ref<TotpyAlgorithm>('SHA1')
const digits = ref(6)
const period = ref<number | ''>(30)

const created = reactive({
  secret: randomSecret(),
  issuer: 'Totpy',
  account: 'test@example.com',
  algorithm: 'SHA1' as TotpyAlgorithm,
  digits: 6,
  period: 30 as number | '',
})

const now = ref(Date.now())
const codes = ref<{ previous: string; current: string; next: string } | null>(null)
const qr = ref('')
const copiedKey = ref<string | null>(null)
const clipboardError = ref(false)

/** Number inputs yield '' while being edited; fall back instead of NaN. */
const toPeriod = (v: number | '') => {
  const n = Number(v)
  return v === '' || !Number.isInteger(n) || n < 1 ? 30 : Math.min(TOTPY_MAX_PERIOD, n)
}

const describeError = (err: unknown) => {
  const code = (err as Error)?.message as TotpyErrorCode
  return TOTPY_ERROR_CODES.includes(code) ? t(`totpy.errors.${code}`) : t('totpy.errors.generic')
}

/** The account the code panel shows, or the reason there is none. */
const state = computed<{ account: TotpyAccount; fromUri: boolean } | { error: string } | null>(() => {
  try {
    if (mode.value === 'create') {
      return {
        fromUri: false,
        account: {
          secret: normalizeSecret(created.secret),
          issuer: created.issuer,
          account: created.account,
          algorithm: created.algorithm,
          digits: created.digits,
          period: toPeriod(created.period),
        },
      }
    }
    const text = input.value.trim()
    if (!text) return null
    if (/^otpauth:/i.test(text)) return { fromUri: true, account: parseUri(text) }
    return {
      fromUri: false,
      account: {
        secret: normalizeSecret(text),
        issuer: '',
        account: '',
        algorithm: algorithm.value,
        digits: digits.value,
        period: toPeriod(period.value),
      },
    }
  } catch (err) {
    return { error: describeError(err) }
  }
})

const account = computed(() => (state.value && 'account' in state.value ? state.value.account : null))
const fromUri = computed(() => !!state.value && 'fromUri' in state.value && state.value.fromUri)
const errorMessage = computed(() => (state.value && 'error' in state.value ? state.value.error : null))

const counter = computed(() => (account.value ? counterAt(now.value, account.value.period) : 0))
const remaining = computed(() => {
  const p = account.value?.period ?? 30
  return p - ((now.value / 1000) % p)
})
const seconds = computed(() => Math.ceil(remaining.value))
const ringOffset = computed(() => RING_C * (1 - remaining.value / (account.value?.period ?? 30)))

const uri = computed(() => (mode.value === 'create' && account.value ? buildUri(account.value) : ''))

let job = 0
watch(
  [account, counter],
  async ([a, c]) => {
    // Account and step can change while the HMACs run; only the latest may land.
    const token = ++job
    if (!a) {
      codes.value = null
      return
    }
    try {
      const key = decodeSecret(a.secret)
      const [previous, current, next] = await Promise.all(
        [c - 1, c, c + 1].map((n) => hotp(key, n, a.algorithm, a.digits)),
      )
      if (token === job) codes.value = { previous, current, next }
    } catch {
      if (token === job) codes.value = null
    }
  },
  { immediate: true },
)

let qrJob = 0
watch(
  uri,
  async (value) => {
    const token = ++qrJob
    if (!value) {
      qr.value = ''
      return
    }
    try {
      const svg = await qrSvg(value)
      if (token === qrJob) qr.value = svg
    } catch {
      if (token === qrJob) qr.value = ''
    }
  },
  { immediate: true },
)

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => (now.value = Date.now()), 250)
})
onBeforeUnmount(() => clearInterval(timer))

/** "123 456", "1234 5678": two halves, as authenticator apps show them. */
const halves = (code: string): [string, string] => {
  const h = Math.floor(code.length / 2)
  return [code.slice(0, h), code.slice(h)]
}

const copy = async (key: string, text: string) => {
  clipboardError.value = false
  try {
    await navigator.clipboard.writeText(text)
    copiedKey.value = key
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null
    }, 1500)
  } catch {
    clipboardError.value = true
  }
}

const regenerate = () => {
  created.secret = randomSecret()
}
</script>

<template>
  <div class="totpy">
    <div class="mode-toggle" role="tablist">
      <button
        v-for="m in MODES"
        :key="m"
        type="button"
        role="tab"
        :aria-selected="mode === m"
        class="mode-btn"
        :class="{ active: mode === m }"
        @click="mode = m"
      >
        {{ t(`totpy.mode.${m}`) }}
      </button>
    </div>

    <div v-if="mode === 'codes'" class="card">
      <label class="field">
        <span>{{ t('totpy.input.label') }}</span>
        <textarea
          v-model="input"
          class="text-input mono"
          rows="2"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('totpy.input.placeholder')"
        />
      </label>

      <dl v-if="account && fromUri" class="details">
        <div v-if="account.issuer">
          <dt>{{ t('totpy.issuer') }}</dt>
          <dd>{{ account.issuer }}</dd>
        </div>
        <div v-if="account.account">
          <dt>{{ t('totpy.account') }}</dt>
          <dd>{{ account.account }}</dd>
        </div>
        <div>
          <dt>{{ t('totpy.algorithm') }}</dt>
          <dd>{{ account.algorithm }}</dd>
        </div>
        <div>
          <dt>{{ t('totpy.digits') }}</dt>
          <dd>{{ account.digits }}</dd>
        </div>
        <div>
          <dt>{{ t('totpy.period') }}</dt>
          <dd>{{ account.period }}</dd>
        </div>
      </dl>

      <div v-else class="row">
        <label class="field">
          <span>{{ t('totpy.algorithm') }}</span>
          <select v-model="algorithm">
            <option v-for="a in TOTPY_ALGORITHMS" :key="a" :value="a">{{ a }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('totpy.digits') }}</span>
          <select v-model.number="digits">
            <option v-for="d in TOTPY_DIGITS" :key="d" :value="d">{{ d }}</option>
          </select>
        </label>
        <label class="field">
          <span>{{ t('totpy.period') }}</span>
          <input v-model.number="period" type="number" min="1" :max="TOTPY_MAX_PERIOD" step="1" class="num" />
        </label>
      </div>
      <p v-if="fromUri" class="hint">{{ t('totpy.fromUri') }}</p>
    </div>

    <template v-else>
      <div class="card">
        <div class="row">
          <label class="field grow">
            <span>{{ t('totpy.issuer') }}</span>
            <input v-model="created.issuer" type="text" maxlength="100" class="text" />
          </label>
          <label class="field grow">
            <span>{{ t('totpy.account') }}</span>
            <input v-model="created.account" type="text" maxlength="100" class="text" />
          </label>
        </div>
        <div class="row">
          <label class="field">
            <span>{{ t('totpy.algorithm') }}</span>
            <select v-model="created.algorithm">
              <option v-for="a in TOTPY_ALGORITHMS" :key="a" :value="a">{{ a }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('totpy.digits') }}</span>
            <select v-model.number="created.digits">
              <option v-for="d in TOTPY_DIGITS" :key="d" :value="d">{{ d }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('totpy.period') }}</span>
            <input
              v-model.number="created.period"
              type="number"
              min="1"
              :max="TOTPY_MAX_PERIOD"
              step="1"
              class="num"
            />
          </label>
        </div>
        <div class="field">
          <label for="totpy-secret">{{ t('totpy.secret') }}</label>
          <div class="inline">
            <input
              id="totpy-secret"
              v-model="created.secret"
              type="text"
              spellcheck="false"
              autocomplete="off"
              class="text mono grow"
            />
            <button class="btn btn-ghost btn-sm" type="button" @click="regenerate">
              {{ t('totpy.actions.newSecret') }}
            </button>
            <button
              class="btn btn-ghost btn-sm"
              type="button"
              :disabled="!account"
              @click="account && copy('secret', account.secret)"
            >
              {{ copiedKey === 'secret' ? t('totpy.actions.copied') : t('totpy.actions.copy') }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="uri" class="card setup">
        <div v-if="qr" class="qr" role="img" :aria-label="t('totpy.qrLabel')" v-html="qr" />
        <div class="setup-text">
          <p class="hint">{{ t('totpy.qrHint') }}</p>
          <span class="label">{{ t('totpy.uri') }}</span>
          <code class="uri">{{ uri }}</code>
          <div>
            <button class="btn btn-ghost btn-sm" type="button" @click="copy('uri', uri)">
              {{ copiedKey === 'uri' ? t('totpy.actions.copied') : t('totpy.actions.copy') }}
            </button>
          </div>
        </div>
      </div>
    </template>

    <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
    <p v-if="clipboardError" class="error">{{ t('totpy.errors.clipboard') }}</p>

    <div v-if="account && codes" class="card codes">
      <div class="current">
        <svg class="ring" :class="{ ending: seconds <= 5 }" viewBox="0 0 44 44" aria-hidden="true">
          <circle class="ring-track" cx="22" cy="22" :r="RING_R" />
          <circle
            class="ring-fill"
            cx="22"
            cy="22"
            :r="RING_R"
            :stroke-dasharray="RING_C"
            :stroke-dashoffset="ringOffset"
          />
          <text x="22" y="22" class="ring-text">{{ seconds }}</text>
        </svg>
        <div class="current-code">
          <span class="label">{{ t('totpy.current') }}</span>
          <code class="code">
            <span>{{ halves(codes.current)[0] }}</span><span>{{ halves(codes.current)[1] }}</span>
          </code>
          <span class="sr-hint">{{ t('totpy.expiresIn', { seconds }) }}</span>
        </div>
        <button class="btn btn-sm" type="button" @click="copy('code', codes.current)">
          {{ copiedKey === 'code' ? t('totpy.actions.copied') : t('totpy.actions.copy') }}
        </button>
      </div>
      <div class="neighbours">
        <div>
          <span class="label">{{ t('totpy.previous') }}</span>
          <code class="code small">
            <span>{{ halves(codes.previous)[0] }}</span><span>{{ halves(codes.previous)[1] }}</span>
          </code>
        </div>
        <div>
          <span class="label">{{ t('totpy.next') }}</span>
          <code class="code small">
            <span>{{ halves(codes.next)[0] }}</span><span>{{ halves(codes.next)[1] }}</span>
          </code>
        </div>
      </div>
      <p class="hint">{{ t('totpy.clock') }}</p>
    </div>

    <p v-else-if="mode === 'codes' && !input.trim()" class="hint empty">{{ t('totpy.empty') }}</p>

    <p class="hint privacy">{{ t('totpy.privacy') }}</p>
  </div>
</template>

<style scoped>
.totpy {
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
.text-input {
  width: 100%;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
  padding: 0.65rem 0.75rem;
  font: inherit;
  resize: vertical;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.85rem;
  word-break: break-all;
}
.row {
  display: flex;
  gap: 0.85rem;
  flex-wrap: wrap;
  align-items: flex-end;
}
.grow {
  flex: 1 1 200px;
}
.field input.text {
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font: inherit;
  min-width: 0;
}
.field input.mono {
  font-size: 0.85rem;
}
.num {
  width: 6rem;
}
/* Selects and number inputs differ in intrinsic height; even them out so the labels line up. */
.row select,
.row .num {
  height: 2.25rem;
}
.inline {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
}
.details {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.5rem;
  margin: 0;
}
.details dt {
  font-size: 0.75rem;
  color: var(--muted);
}
.details dd {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.setup {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 1.25rem;
}
.qr {
  width: 200px;
  max-width: 100%;
  aspect-ratio: 1;
  flex: 0 0 auto;
}
.qr :deep(svg) {
  width: 100%;
  height: 100%;
  display: block;
}
.setup-text {
  flex: 1 1 260px;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
}
.uri {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
  word-break: break-all;
  user-select: all;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
}
.label {
  font-size: 0.8rem;
  color: var(--muted);
}
.codes {
  gap: 1rem;
}
.current {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex-wrap: wrap;
}
.current-code {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
}
.code {
  display: inline-flex;
  gap: 0.4em;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: clamp(1.7rem, 8vw, 2.2rem);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--ink);
}
.code.small {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--muted);
}
.ring {
  width: 56px;
  height: 56px;
  flex: 0 0 auto;
}
.ring-track,
.ring-fill {
  fill: none;
  stroke-width: 4;
}
.ring-track {
  stroke: var(--border);
}
.ring-fill {
  stroke: var(--accent);
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: 22px 22px;
  transition: stroke-dashoffset 0.25s linear;
}
.ring.ending .ring-fill {
  stroke: #b53a1f;
}
.ring-text {
  font-size: 13px;
  font-weight: 700;
  fill: var(--ink);
  text-anchor: middle;
  dominant-baseline: central;
}
.sr-hint {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.neighbours {
  display: flex;
  gap: 2rem;
  flex-wrap: wrap;
}
.neighbours > div {
  display: flex;
  flex-direction: column;
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.empty {
  text-align: center;
  padding: 1rem 0;
}
.privacy {
  text-align: center;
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
