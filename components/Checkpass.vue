<script setup lang="ts">
/**
 * Checkpass.vue
 *
 * Password input with show/hide, and `useCheckpass.analyze` run on every
 * keystroke: a 0–4 meter, the estimated guesses (as a power of ten and
 * in bits), crack times for four attacker scenarios, the weaknesses
 * found with suggestions, and the decomposition the estimate is based on.
 *
 * The password lives only in a ref: no storage, no network. While it is
 * hidden, every echo of it (matched tokens in the weaknesses and the
 * breakdown) is masked too, so the results are safe to show on screen.
 * Durations are formatted with `Intl.NumberFormat` unit style, so "3
 * hours" is pluralised correctly in every locale without extra strings.
 */
import type { CheckpassMatch } from '~/composables/useCheckpass'
import { CHECKPASS_MAX_LENGTH } from '~/composables/useCheckpass'

const { t, locale } = useI18n()
const localePath = useLocalePath()
const { analyze, timeParts } = useCheckpass()

const SCORE_KEYS = ['veryWeak', 'weak', 'fair', 'good', 'strong']

const SCENARIO_RATES: Record<string, number> = {
  onlineThrottled: 100,
  onlineFast: 10,
  offlineSlow: 1e4,
  offlineFast: 1e10,
}

const password = ref('')
const visible = ref(false)

const result = computed(() => (password.value.length > 0 ? analyze(password.value) : null))

const mask = (s: string) => (visible.value ? s : '•'.repeat([...s].length))

const formatNumber = (value: number, options: Intl.NumberFormatOptions): string => {
  try {
    return new Intl.NumberFormat(locale.value, options).format(value)
  } catch {
    return String(value)
  }
}

const exponent = computed(() =>
  result.value ? formatNumber(result.value.guessesLog10, { maximumFractionDigits: 1 }) : '',
)
const bits = computed(() =>
  result.value ? Math.round(result.value.guessesLog10 * Math.log2(10)) : 0,
)

const classList = computed(() => {
  if (!result.value) return []
  const c = result.value.classes
  return (['lower', 'upper', 'digit', 'symbol', 'other'] as const).filter((k) => c[k])
})

const formatDuration = (secondsLog10: number): string => {
  const { unit, value } = timeParts(secondsLog10)
  if (unit === 'instant' || unit === 'centuries') return t(`checkpass.time.${unit}`)
  return formatNumber(value, { style: 'unit', unit, unitDisplay: 'long' })
}

const rate = (scenario: string) =>
  formatNumber(SCENARIO_RATES[scenario], { notation: 'compact', compactDisplay: 'long' })

const patternLabel = (m: CheckpassMatch): string => {
  if (m.pattern === 'dictionary') {
    return t(m.dictionary === 'passwords' ? 'checkpass.patterns.password' : 'checkpass.patterns.word')
  }
  return t(`checkpass.patterns.${m.pattern}`)
}

const patternDetails = (m: CheckpassMatch): string[] => {
  const out: string[] = []
  if (m.pattern === 'dictionary') {
    if (m.reversed) out.push(t('checkpass.details.reversed'))
    if (m.l33t) out.push(t('checkpass.details.l33t'))
    if (m.caps && m.caps !== 'none') out.push(t('checkpass.details.caps'))
  }
  if (m.pattern === 'spatial' && m.layout) {
    out.push(m.layout === 'keypad' ? t('checkpass.details.keypad') : m.layout.toUpperCase())
  }
  if (m.pattern === 'repeat' && m.count) out.push(`×${m.count}`)
  return out
}

const clear = () => {
  password.value = ''
}
</script>

<template>
  <div class="checkpass">
    <div class="card">
      <div class="field">
        <label for="checkpass-password" class="title">{{ t('checkpass.input') }}</label>
        <div class="pw-row">
          <!-- data-*ignore: keep password managers from offering to save what is being tested. -->
          <input
            id="checkpass-password"
            v-model="password"
            :type="visible ? 'text' : 'password'"
            class="pw-input mono"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            :placeholder="t('checkpass.inputPlaceholder')"
          />
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :aria-pressed="visible"
            @click="visible = !visible"
          >
            {{ visible ? t('checkpass.actions.hide') : t('checkpass.actions.show') }}
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="password.length === 0"
            @click="clear"
          >
            {{ t('checkpass.actions.clear') }}
          </button>
        </div>
      </div>
      <p class="privacy">{{ t('checkpass.privacy') }}</p>
    </div>

    <p v-if="!result" class="empty">{{ t('checkpass.empty') }}</p>

    <template v-else>
      <div class="card verdict">
        <div
          class="meter"
          role="meter"
          aria-valuemin="0"
          aria-valuemax="4"
          :aria-valuenow="result.score"
          :aria-valuetext="t(`checkpass.score.${SCORE_KEYS[result.score]}`)"
        >
          <span
            v-for="i in 5"
            :key="i"
            class="seg"
            :class="i - 1 <= result.score ? `on s${result.score}` : ''"
          />
        </div>
        <div class="verdict-head">
          <strong class="score-label" :class="`c${result.score}`">
            {{ t(`checkpass.score.${SCORE_KEYS[result.score]}`) }}
          </strong>
          <span class="guesses">
            {{ t('checkpass.guesses') }}
            <span class="mono">≈ 10<sup>{{ exponent }}</sup></span>
            · {{ t('checkpass.bits', { bits }) }}
          </span>
        </div>
        <div class="facts">
          <span class="chip">{{ t('checkpass.length', { count: result.length }) }}</span>
          <span v-for="c in classList" :key="c" class="chip">{{ t(`checkpass.classes.${c}`) }}</span>
        </div>
        <p v-if="result.truncated" class="hint">
          {{ t('checkpass.truncated', { max: CHECKPASS_MAX_LENGTH }) }}
        </p>
      </div>

      <div class="card">
        <span class="title">{{ t('checkpass.crack.title') }}</span>
        <ul class="scenarios">
          <li v-for="ct in result.crackTimes" :key="ct.scenario" class="scenario">
            <div class="scenario-text">
              <strong>{{ t(`checkpass.scenarios.${ct.scenario}.name`) }}</strong>
              <span class="hint">
                {{ t(`checkpass.scenarios.${ct.scenario}.desc`, { rate: rate(ct.scenario) }) }}
              </span>
            </div>
            <span class="duration">{{ formatDuration(ct.secondsLog10) }}</span>
          </li>
        </ul>
        <p class="hint">{{ t('checkpass.crack.hint') }}</p>
      </div>

      <div class="card">
        <span class="title">{{ t('checkpass.issues.title') }}</span>
        <p v-if="result.issues.length === 0" class="ok">{{ t('checkpass.issues.none') }}</p>
        <ul v-else class="issues">
          <li v-for="issue in result.issues" :key="issue.code">
            {{ t(`checkpass.issues.${issue.code}`) }}
            <code v-if="issue.token" class="token mono">{{ mask(issue.token) }}</code>
          </li>
        </ul>
        <span class="title">{{ t('checkpass.suggestions.title') }}</span>
        <ul class="suggestions">
          <li v-for="s in result.suggestions" :key="s">{{ t(`checkpass.suggestions.${s}`) }}</li>
        </ul>
      </div>

      <div class="card">
        <span class="title">{{ t('checkpass.breakdown.title') }}</span>
        <ol class="breakdown">
          <li v-for="(m, i) in result.sequence" :key="i" class="part" :class="`p-${m.pattern}`">
            <code class="token mono">{{ mask(m.token) }}</code>
            <span class="part-kind">{{ patternLabel(m) }}</span>
            <span v-for="d in patternDetails(m)" :key="d" class="part-detail">{{ d }}</span>
            <span class="part-guesses mono">10<sup>{{ formatNumber(m.log10, { maximumFractionDigits: 1 }) }}</sup></span>
          </li>
        </ol>
        <p class="hint">{{ t('checkpass.breakdown.hint') }}</p>
      </div>
    </template>

    <div class="card cta">
      <span>{{ t('checkpass.createpass.lead') }}</span>
      <NuxtLink :to="localePath('/createpass')" class="btn btn-sm">
        {{ t('checkpass.createpass.link') }}
      </NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.checkpass {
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
  gap: 0.75rem;
}
.title {
  font-weight: 600;
  font-size: 0.95rem;
}
.pw-row {
  display: flex;
  gap: 0.4rem;
  align-items: stretch;
  flex-wrap: wrap;
}
.pw-input {
  flex: 1 1 16rem;
  min-width: 0;
  font-size: 1.05rem;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
}
.pw-input:focus {
  outline: none;
  border-color: var(--accent);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.privacy {
  margin: 0;
  font-size: 0.85rem;
  padding: 0.5rem 0.7rem;
  border-radius: 6px;
  background: #eef5ea;
  color: #2b5c1c;
}
.empty {
  margin: 0;
  color: var(--muted);
  text-align: center;
}
.meter {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 0.3rem;
}
.seg {
  height: 0.5rem;
  border-radius: 999px;
  background: var(--border);
}
.seg.on.s0 { background: #c44; }
.seg.on.s1 { background: #d77; }
.seg.on.s2 { background: #d9a23a; }
.seg.on.s3 { background: #6c8c4a; }
.seg.on.s4 { background: #3f7d3c; }
.verdict-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.35rem 1rem;
}
.score-label {
  font-size: 1.25rem;
}
.score-label.c0 { color: #b53a1f; }
.score-label.c1 { color: #b8513a; }
.score-label.c2 { color: #9a6c12; }
.score-label.c3 { color: #4f6d33; }
.score-label.c4 { color: #2f6a2c; }
.guesses {
  color: var(--muted);
  font-size: 0.9rem;
}
.guesses .mono {
  color: var(--ink);
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.chip {
  font-size: 0.78rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg, #fff);
}
.hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}
.scenarios {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.scenario {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg, #fff);
}
.scenario-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  font-size: 0.9rem;
}
.duration {
  font-weight: 700;
  white-space: nowrap;
  text-align: right;
}
.ok {
  margin: 0;
  color: #2b5c1c;
  font-weight: 600;
}
.issues,
.suggestions {
  margin: 0;
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  font-size: 0.9rem;
  line-height: 1.5;
}
.issues li::marker {
  color: #b53a1f;
}
.token {
  font-size: 0.85em;
  padding: 0.05rem 0.35rem;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg, #fff);
  word-break: break-all;
}
.breakdown {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.part {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.35rem;
  padding: 0.35rem 0.55rem;
  border-radius: 6px;
  border: 1px solid var(--border);
  border-left-width: 4px;
  background: var(--bg, #fff);
  font-size: 0.82rem;
  max-width: 100%;
}
.part .token {
  border: 0;
  padding: 0;
  background: transparent;
  font-size: 0.95rem;
}
.part-kind {
  font-weight: 600;
}
.part-detail {
  color: var(--muted);
}
.part-guesses {
  color: var(--muted);
}
.p-dictionary { border-left-color: #c44; }
.p-spatial { border-left-color: #8a5cc4; }
.p-sequence { border-left-color: #3a7bc4; }
.p-repeat { border-left-color: #c48a3a; }
.p-date,
.p-year { border-left-color: #3aa39a; }
.p-bruteforce { border-left-color: #8c8c8c; }
.cta {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.6rem 1rem;
  font-size: 0.9rem;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
</style>
