<script setup lang="ts">
/**
 * Subby.vue
 *
 * One CIDR input with example chips; everything else recalculates live
 * from it: the network summary (each row copyable), notes for the
 * special prefixes, the IPv4 binary view with network and host bits
 * told apart, the split into longer prefixes and the "is it inside?"
 * check. Counts are exact BigInts formatted in the UI language, with the
 * power of two beside them. The split prefix starts two bits longer and
 * is moved back into range when the network changes under it.
 */
import type { SubbyError, SubbyNetwork, SubbyVersion } from '~/composables/useSubby'
import { SUBBY_SPLIT_LIMIT } from '~/composables/useSubby'

const { t, locale } = useI18n()
const { parseCidr, format, expand, toBinary, classify, split, check, bits } = useSubby()

const EXAMPLES = ['192.168.1.10/24', '10.0.0.1 255.255.255.252', '100.64.12.7/10', '2001:db8:abcd:12::1/64', 'fd12:3456:789a::/48']

const input = ref('192.168.1.10/24')
const splitPrefix = ref<number | ''>(26)
const checkInput = ref('')
const copiedKey = ref<string | null>(null)

const errorText = (error: SubbyError) => t(`subby.errors.${error.code}`, error.params ?? {})

const parsed = computed(() => (input.value.trim() === '' ? null : parseCidr(input.value)))
const net = computed<SubbyNetwork | null>(() => (parsed.value?.ok ? parsed.value.value : null))
const inputError = computed(() => (parsed.value && !parsed.value.ok ? errorText(parsed.value.error) : null))

const numberFormat = computed(() => new Intl.NumberFormat(locale.value))
const fmtCount = (n: bigint) => numberFormat.value.format(n)

const addr = (value: bigint) => format(net.value!.version, value)
const cidr = (n: SubbyNetwork) => `${format(n.version, n.network)}/${n.prefix}`

const type = computed(() => (net.value ? classify(net.value.version, net.value.address) : null))

interface Row {
  key: string
  value: string
  /** Counts copy as plain digits but display with locale grouping. */
  display?: string
  /** Exponent shown as 2^n next to the total. */
  power?: number
}

const rows = computed<Row[]>(() => {
  const n = net.value
  if (!n) return []
  const hostBits = bits(n.version) - n.prefix
  const list: Row[] = [{ key: 'address', value: addr(n.address) }]
  if (n.version === 6) list.push({ key: 'expanded', value: expand(n.address) })
  list.push({ key: 'network', value: cidr(n) })
  if (n.version === 4) {
    list.push({ key: 'netmask', value: format(4, n.mask) })
    list.push({ key: 'wildcard', value: format(4, n.wildcard) })
    if (n.hasBroadcast) list.push({ key: 'broadcast', value: addr(n.last) })
  }
  list.push({ key: 'firstUsable', value: addr(n.firstUsable) })
  list.push({ key: 'lastUsable', value: addr(n.lastUsable) })
  list.push({ key: 'total', value: n.total.toString(), display: fmtCount(n.total), power: hostBits })
  list.push({ key: 'usable', value: n.usable.toString(), display: fmtCount(n.usable) })
  return list
})

const notes = computed(() => {
  const n = net.value
  if (!n) return []
  const hostBits = bits(n.version) - n.prefix
  const list: string[] = []
  if (n.address !== n.network) {
    list.push(t('subby.notes.hostBits', { address: addr(n.address), network: cidr(n) }))
  }
  if (n.version === 4 && hostBits === 1) list.push(t('subby.notes.p2p4'))
  else if (n.version === 4 && hostBits === 0) list.push(t('subby.notes.single'))
  else if (n.version === 6 && hostBits === 1) list.push(t('subby.notes.p2p6'))
  else if (n.version === 6 && hostBits === 0) list.push(t('subby.notes.single'))
  else if (n.version === 6) list.push(t('subby.notes.anycast6'))
  return list
})

/** Dotted binary split where the prefix ends (each dot counts as a character). */
const binaryRows = computed(() => {
  const n = net.value
  if (!n || n.version !== 4) return []
  const cut = n.prefix + Math.floor(n.prefix / 8)
  const make = (key: string, value: bigint) => {
    const b = toBinary(value)
    return { key, net: b.slice(0, cut), host: b.slice(cut) }
  }
  const list = [make('address', n.address), make('netmask', n.mask), make('network', n.network)]
  if (n.hasBroadcast) list.push(make('broadcast', n.last))
  return list
})

const maxSplit = computed(() => (net.value ? bits(net.value.version) : 32))
const minSplit = computed(() => (net.value ? net.value.prefix + 1 : 1))

watch(
  () => (net.value ? `${net.value.version}/${net.value.prefix}` : ''),
  () => {
    const n = net.value
    if (!n) return
    const p = Number(splitPrefix.value)
    if (splitPrefix.value === '' || p < minSplit.value || p > maxSplit.value) {
      splitPrefix.value = Math.min(n.prefix + 2, maxSplit.value)
    }
  },
)

const canSplit = computed(() => net.value !== null && net.value.prefix < maxSplit.value)

const splitValid = computed(() => {
  const p = Number(splitPrefix.value)
  return splitPrefix.value !== '' && Number.isInteger(p) && p >= minSplit.value && p <= maxSplit.value
})

const subnets = computed(() =>
  net.value && canSplit.value && splitValid.value ? split(net.value, Number(splitPrefix.value)) : null,
)

const checkResult = computed(() => {
  const n = net.value
  if (!n || checkInput.value.trim() === '') return null
  const other = parseCidr(checkInput.value)
  if (!other.ok) return { error: errorText(other.error) }
  if (other.value.version !== n.version) {
    return { error: t('subby.check.versionMismatch', { network: n.version, other: other.value.version }) }
  }
  const res = check(n, other.value)
  const target = other.value.total === 1n ? addr(other.value.address) : cidr(other.value)
  return {
    error: null,
    inside: res.inside,
    headline: t(res.inside ? 'subby.check.inside' : 'subby.check.outside', { target, network: cidr(n) }),
    role: res.inside ? (res.role ? t(`subby.check.roles.${res.role}`) : t('subby.check.roles.subnet')) : null,
  }
})

const copy = async (key: string, value: string) => {
  try {
    await navigator.clipboard.writeText(value)
    copiedKey.value = key
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null
    }, 1500)
  } catch {
    // silent
  }
}

const versionLabel = (v: SubbyVersion) => `IPv${v}`
</script>

<template>
  <div class="subby">
    <div class="card">
      <label class="field">
        <span>{{ t('subby.input.label') }}</span>
        <input
          v-model="input"
          type="text"
          class="text-input mono"
          :class="{ 'is-err': inputError }"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          :placeholder="t('subby.input.placeholder')"
        />
      </label>
      <div class="examples">
        <span class="examples-label">{{ t('subby.input.examples') }}</span>
        <button
          v-for="ex in EXAMPLES"
          :key="ex"
          type="button"
          class="example-chip mono"
          @click="input = ex"
        >
          {{ ex }}
        </button>
      </div>
      <p class="hint">{{ t('subby.input.hint') }}</p>
      <p v-if="inputError" class="error">{{ inputError }}</p>
    </div>

    <p v-if="!parsed" class="card empty">{{ t('subby.empty') }}</p>

    <template v-if="net">
      <div class="card">
        <header class="head">
          <span class="title">{{ t('subby.results.title') }}</span>
          <span class="badge mono">{{ versionLabel(net.version) }} · /{{ net.prefix }}</span>
        </header>
        <ul class="rows">
          <li v-for="row in rows" :key="row.key" class="row">
            <span class="row-label">{{ t(`subby.fields.${row.key}`) }}</span>
            <span class="row-value mono">
              {{ row.display ?? row.value }}
              <span v-if="row.power !== undefined" class="power">2<sup>{{ row.power }}</sup></span>
            </span>
            <button class="btn btn-ghost btn-sm" type="button" @click="copy(row.key, row.value)">
              {{ copiedKey === row.key ? t('subby.actions.copied') : t('subby.actions.copy') }}
            </button>
          </li>
          <li v-if="type" class="row">
            <span class="row-label">{{ t('subby.fields.type') }}</span>
            <span class="row-value">
              <strong>{{ t(`subby.types.${type.id}`) }}</strong>
              <span v-if="type.source" class="source mono">{{ type.source }}</span>
            </span>
            <span />
          </li>
        </ul>
        <ul v-if="notes.length > 0" class="notes">
          <li v-for="note in notes" :key="note">{{ note }}</li>
        </ul>
      </div>

      <div v-if="binaryRows.length > 0" class="card">
        <header class="head">
          <span class="title">{{ t('subby.binary.title') }}</span>
          <span class="legend">
            <span class="swatch net-bits" />{{ t('subby.binary.network') }}
            <span class="swatch host-bits" />{{ t('subby.binary.host') }}
          </span>
        </header>
        <ul class="rows">
          <li v-for="b in binaryRows" :key="b.key" class="bin-row">
            <span class="row-label">{{ t(`subby.fields.${b.key}`) }}</span>
            <span class="bits mono"><span class="net-bits">{{ b.net }}</span><span class="host-bits">{{ b.host }}</span></span>
          </li>
        </ul>
      </div>

      <div class="card">
        <header class="head">
          <span class="title">{{ t('subby.split.title') }}</span>
        </header>
        <p v-if="!canSplit" class="hint">{{ t('subby.split.single') }}</p>
        <template v-else>
          <label class="field split-field">
            <span>{{ t('subby.split.prefix') }}</span>
            <span class="prefix-input">
              <span class="mono">/</span>
              <input
                v-model.number="splitPrefix"
                type="number"
                :min="minSplit"
                :max="maxSplit"
                class="num-input mono"
              />
            </span>
          </label>
          <p v-if="!subnets" class="error">
            {{ t('subby.errors.splitRange', { min: minSplit, max: maxSplit }) }}
          </p>
          <template v-else>
            <p class="summary">
              {{ t('subby.split.summary', { count: fmtCount(subnets.total), size: fmtCount(subnets.size) }) }}
            </p>
            <div class="table-wrap">
              <table class="subnets mono">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{{ t('subby.split.subnet') }}</th>
                    <th>{{ t('subby.split.range') }}</th>
                    <th v-if="net.version === 4">{{ t('subby.fields.broadcast') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(s, i) in subnets.items" :key="i">
                    <td class="idx">{{ i + 1 }}</td>
                    <td>{{ cidr(s) }}</td>
                    <td>
                      {{ addr(s.firstUsable) }}<template v-if="s.firstUsable !== s.lastUsable"> – {{ addr(s.lastUsable) }}</template>
                    </td>
                    <td v-if="net.version === 4">{{ s.hasBroadcast ? addr(s.last) : '—' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-if="subnets.total > BigInt(subnets.items.length)" class="hint">
              {{ t('subby.split.capped', { shown: SUBBY_SPLIT_LIMIT, total: fmtCount(subnets.total) }) }}
            </p>
          </template>
        </template>
      </div>

      <div class="card">
        <header class="head">
          <span class="title">{{ t('subby.check.title') }}</span>
        </header>
        <label class="field">
          <span>{{ t('subby.check.label') }}</span>
          <input
            v-model="checkInput"
            type="text"
            class="text-input mono"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            :placeholder="net.version === 4 ? '192.168.1.77' : '2001:db8::77'"
          />
        </label>
        <p v-if="checkResult?.error" class="error">{{ checkResult.error }}</p>
        <div v-else-if="checkResult" class="verdict" :class="checkResult.inside ? 'is-in' : 'is-out'">
          <strong>{{ checkResult.headline }}</strong>
          <span v-if="checkResult.role">{{ checkResult.role }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.subby {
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
.badge {
  font-size: 0.8rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--ink);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.text-input,
.num-input {
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font: inherit;
}
.text-input {
  width: 100%;
  font-size: 0.95rem;
}
.text-input.is-err {
  border-color: #c84a2e;
  background: #fdf1ee;
}
.num-input {
  width: 5.5rem;
}
.examples {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.examples-label {
  font-size: 0.78rem;
  color: var(--muted);
  margin-right: 0.2rem;
}
.example-chip {
  padding: 0.25rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg, #fff);
  font-size: 0.8rem;
  cursor: pointer;
  color: var(--ink);
}
.example-chip:hover {
  border-color: var(--accent);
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
.empty {
  margin: 0;
  color: var(--muted);
  text-align: center;
  font-size: 0.9rem;
}
.rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.row {
  display: grid;
  grid-template-columns: 11rem 1fr auto;
  gap: 0.5rem;
  align-items: center;
}
.row-label {
  font-size: 0.85rem;
  color: var(--muted);
}
.row-value {
  padding: 0.35rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg, #fff);
  font-size: 0.88rem;
  overflow-wrap: anywhere;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.6rem;
}
.power {
  color: var(--muted);
  font-size: 0.8rem;
}
.source {
  color: var(--muted);
  font-size: 0.78rem;
}
.notes {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.84rem;
  color: var(--muted);
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.legend {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  color: var(--muted);
}
.swatch {
  display: inline-block;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 3px;
  margin-left: 0.4rem;
}
.swatch.net-bits {
  background: var(--accent);
}
.swatch.host-bits {
  background: var(--border);
}
.bin-row {
  display: grid;
  grid-template-columns: 11rem 1fr;
  gap: 0.5rem;
  align-items: center;
}
.bits {
  font-size: 0.88rem;
  letter-spacing: 0.04em;
  overflow-wrap: anywhere;
}
.bits .net-bits {
  color: var(--accent);
  font-weight: 600;
}
.bits .host-bits {
  color: var(--muted);
}
.split-field {
  max-width: 14rem;
}
.prefix-input {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}
.summary {
  margin: 0;
  font-size: 0.88rem;
}
.table-wrap {
  max-height: 22rem;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.subnets {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
}
.subnets th,
.subnets td {
  text-align: left;
  padding: 0.35rem 0.6rem;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.subnets th {
  position: sticky;
  top: 0;
  background: var(--surface);
  font-family: system-ui, sans-serif;
  font-weight: 600;
  color: var(--muted);
}
.subnets tr:last-child td {
  border-bottom: 0;
}
.idx {
  color: var(--muted);
}
.verdict {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.6rem 0.8rem;
  border-radius: 6px;
  font-size: 0.88rem;
  overflow-wrap: anywhere;
}
.verdict.is-in {
  background: #eaf5ec;
  border: 1px solid #b9dcc0;
  color: #1f5a2c;
}
.verdict.is-out {
  background: #fdf1ee;
  border: 1px solid #f0c4b8;
  color: #8a2e17;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.btn-sm {
  padding: 0.3rem 0.7rem;
  font-size: 0.8rem;
}
@media (max-width: 640px) {
  .row {
    grid-template-columns: 1fr auto;
  }
  .row-label {
    grid-column: 1 / -1;
  }
  .bin-row {
    grid-template-columns: 1fr;
  }
}
</style>
