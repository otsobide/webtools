/**
 * useSubby
 *
 * Composable powering the Subby tool: a CIDR subnet calculator for IPv4
 * and IPv6. Addresses are BigInts, so a /0 IPv6 network (2^128
 * addresses) counts exactly.
 *
 * Input is `address/prefix`, `address/dotted-mask` (IPv4, contiguous
 * masks only) or a bare address (a /32 or /128 host). A space works as
 * well as the slash, so "10.0.0.1 255.0.0.0" pasted from a router config
 * parses. Host bits may be set; the network is derived from them.
 *
 * Validation is strict on purpose: IPv4 octets with a leading zero are
 * rejected because `inet_aton` and many libraries read them as octal
 * (010 = 8), so the same text means different addresses to different
 * tools. IPv6 accepts `::` once, 1–4 hex digits per group and a dotted
 * IPv4 tail; zone IDs (`%eth0`) are refused since they name an
 * interface, not part of the address.
 *
 * Usable hosts: IPv4 drops the network and broadcast addresses, except
 * /31 (RFC 3021 point-to-point, both usable) and /32. IPv6 has no
 * broadcast, so only the all-zeros Subnet-Router anycast address
 * (RFC 4291 §2.6.1) is left out, except /127 (RFC 6164) and /128.
 *
 * Output follows RFC 5952: lowercase, no leading zeros, the longest run
 * of 2+ zero groups (the first one on a tie) as `::`, and IPv4-mapped
 * addresses in mixed notation (`::ffff:192.0.2.1`), as §5 recommends.
 */

export type SubbyVersion = 4 | 6

export type SubbyErrorCode =
  | 'format'
  | 'ipv4Format'
  | 'ipv4Octet'
  | 'ipv4LeadingZero'
  | 'ipv6Format'
  | 'ipv6DoubleColon'
  | 'ipv6Group'
  | 'ipv6Count'
  | 'ipv6Zone'
  | 'prefixFormat'
  | 'prefixRange'
  | 'maskNotContiguous'

export interface SubbyError {
  code: SubbyErrorCode
  params?: Record<string, string | number>
}

export interface SubbyNetwork {
  version: SubbyVersion
  /** The address as typed (host bits may be set). */
  address: bigint
  prefix: number
  network: bigint
  /** Last address of the range; the broadcast address on IPv4. */
  last: bigint
  firstUsable: bigint
  lastUsable: bigint
  total: bigint
  usable: bigint
  mask: bigint
  wildcard: bigint
  /** IPv4 /0–/30 only. */
  hasBroadcast: boolean
}

export type SubbyTypeId =
  | 'unspecified'
  | 'thisNetwork'
  | 'private'
  | 'cgnat'
  | 'loopback'
  | 'linkLocal'
  | 'ietf'
  | 'documentation'
  | 'benchmarking'
  | 'multicast'
  | 'reserved'
  | 'broadcast'
  | 'ipv4Mapped'
  | 'nat64'
  | 'discard'
  | 'teredo'
  | 'sixToFour'
  | 'ula'
  | 'siteLocal'
  | 'global'

export interface SubbyType {
  id: SubbyTypeId
  /** Range and RFC that define it, e.g. "10.0.0.0/8 · RFC 1918". */
  source: string
}

/** Role of a single address within a network, for the "is it inside?" check. */
export type SubbyRole = 'network' | 'broadcast' | 'anycast' | 'host'

export type SubbyCheck =
  | { inside: false }
  | { inside: true; role: SubbyRole | null }

type Parsed<T> = { ok: true; value: T } | { ok: false; error: SubbyError }

const fail = (code: SubbyErrorCode, params?: SubbyError['params']): { ok: false; error: SubbyError } => ({
  ok: false,
  error: params ? { code, params } : { code },
})

const BITS: Record<SubbyVersion, number> = { 4: 32, 6: 128 }

/** Show at most this many subnets; the total is still reported. */
export const SUBBY_SPLIT_LIMIT = 256

const parseIpv4 = (s: string): Parsed<bigint> => {
  const parts = s.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) {
    // A part with 4+ digits is a bad octet, not a bad shape.
    const long = parts.length === 4 ? parts.find((p) => /^\d+$/.test(p) && p.length > 3) : undefined
    return long ? fail('ipv4Octet', { octet: long }) : fail('ipv4Format')
  }
  let value = 0n
  for (const p of parts) {
    if (p.length > 1 && p.startsWith('0')) return fail('ipv4LeadingZero', { octet: p })
    const n = Number(p)
    if (n > 255) return fail('ipv4Octet', { octet: p })
    value = (value << 8n) | BigInt(n)
  }
  return { ok: true, value }
}

const parseIpv6 = (s: string): Parsed<bigint> => {
  if (s.includes('%')) return fail('ipv6Zone')
  if (!/^[0-9a-fA-F:.]+$/.test(s)) return fail('ipv6Format')
  const dbl = s.indexOf('::')
  if (dbl !== -1 && s.indexOf('::', dbl + 1) !== -1) return fail('ipv6DoubleColon')
  const split = (part: string) => (part === '' ? [] : part.split(':'))
  const head = dbl === -1 ? split(s) : split(s.slice(0, dbl))
  const tail = dbl === -1 ? [] : split(s.slice(dbl + 2))

  const groups: number[][] = [[], []]
  const sides = [head, tail]
  // Only the very last token of the address may be dotted IPv4, so never one right before `::`.
  const lastSide = dbl === -1 ? 0 : 1
  for (let side = 0; side < 2; side++) {
    const tokens = sides[side]
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (side !== lastSide || i !== tokens.length - 1) return fail('ipv6Format')
        const v4 = parseIpv4(tok)
        if (!v4.ok) return v4
        groups[side].push(Number(v4.value >> 16n), Number(v4.value & 0xffffn))
        continue
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) {
        return tok === '' ? fail('ipv6Format') : fail('ipv6Group', { group: tok })
      }
      groups[side].push(parseInt(tok, 16))
    }
  }
  const count = groups[0].length + groups[1].length
  if (dbl === -1 ? count !== 8 : count > 7) return fail('ipv6Count', { count })
  const all = [...groups[0], ...Array<number>(8 - count).fill(0), ...groups[1]]
  return { ok: true, value: all.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n) }
}

const parseAddress = (s: string): Parsed<{ version: SubbyVersion; value: bigint }> => {
  const version: SubbyVersion = s.includes(':') ? 6 : 4
  const parsed = version === 6 ? parseIpv6(s) : parseIpv4(s)
  return parsed.ok ? { ok: true, value: { version, value: parsed.value } } : parsed
}

const maskFor = (version: SubbyVersion, prefix: number): bigint => {
  const bits = BigInt(BITS[version])
  const all = (1n << bits) - 1n
  return all ^ ((1n << (bits - BigInt(prefix))) - 1n)
}

/** All the numbers for `address/prefix`. */
const describe = (version: SubbyVersion, address: bigint, prefix: number): SubbyNetwork => {
  const bits = BITS[version]
  const mask = maskFor(version, prefix)
  const wildcard = ((1n << BigInt(bits)) - 1n) ^ mask
  const network = address & mask
  const last = network | wildcard
  const total = wildcard + 1n
  const hostBits = bits - prefix
  let firstUsable = network
  let lastUsable = last
  // /31 and /32 (RFC 3021), /127 and /128 (RFC 6164): every address is usable.
  if (hostBits >= 2) {
    firstUsable = network + 1n
    if (version === 4) lastUsable = last - 1n
  }
  return {
    version,
    address,
    prefix,
    network,
    last,
    firstUsable,
    lastUsable,
    total,
    usable: lastUsable - firstUsable + 1n,
    mask,
    wildcard,
    hasBroadcast: version === 4 && hostBits >= 2,
  }
}

const parseCidr = (text: string): Parsed<SubbyNetwork> => {
  const parts = text.trim().split(/\s*\/\s*|\s+/)
  if (parts.length > 2 || parts[0] === '') return fail('format')
  const addr = parseAddress(parts[0])
  if (!addr.ok) return addr
  const { version, value } = addr.value
  const bits = BITS[version]
  if (parts.length === 1) return { ok: true, value: describe(version, value, bits) }

  const suffix = parts[1]
  let prefix: number
  if (/^\d+$/.test(suffix)) {
    prefix = Number(suffix)
    if (prefix > bits) return fail('prefixRange', { max: bits })
  } else if (version === 4 && suffix.includes('.')) {
    const mask = parseIpv4(suffix)
    if (!mask.ok) return mask
    const inverted = mask.value ^ 0xffffffffn
    // A contiguous mask inverts to 0…01…1, and adding one to that clears every bit.
    if ((inverted & (inverted + 1n)) !== 0n) return fail('maskNotContiguous', { mask: suffix })
    prefix = 32 - inverted.toString(2).replace(/0/g, '').length
  } else {
    return fail('prefixFormat', { max: bits })
  }
  return { ok: true, value: describe(version, value, prefix) }
}

const formatIpv4 = (value: bigint) =>
  [24n, 16n, 8n, 0n].map((shift) => String((value >> shift) & 0xffn)).join('.')

const ipv6Groups = (value: bigint) =>
  Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(112 - 16 * i)) & 0xffffn))

/** RFC 5952 canonical text. */
const compressIpv6 = (value: bigint): string => {
  const groups = ipv6Groups(value)
  const mapped = value >> 32n === 0xffffn
  const hexCount = mapped ? 6 : 8
  let bestStart = -1
  let bestLen = 1
  for (let i = 0; i < hexCount; ) {
    if (groups[i] !== 0) {
      i++
      continue
    }
    let j = i
    while (j < hexCount && groups[j] === 0) j++
    if (j - i > bestLen) {
      bestStart = i
      bestLen = j - i
    }
    i = j
  }
  const hex = groups.slice(0, hexCount).map((g) => g.toString(16))
  if (mapped) hex.push(formatIpv4(value & 0xffffffffn))
  if (bestStart === -1) return hex.join(':')
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`
}

const expandIpv6 = (value: bigint) => ipv6Groups(value).map((g) => g.toString(16).padStart(4, '0')).join(':')

interface Range {
  version: SubbyVersion
  base: bigint
  prefix: number
  id: SubbyTypeId
  source: string
}

const v4 = (a: number, b: number, c: number, d: number) => (BigInt(a) << 24n) | (BigInt(b) << 16n) | (BigInt(c) << 8n) | BigInt(d)
const v6 = (s: string) => (parseIpv6(s) as { ok: true; value: bigint }).value

/** Special-purpose ranges, most specific first (IANA special-purpose registries). */
const RANGES: Range[] = [
  { version: 4, base: v4(0, 0, 0, 0), prefix: 32, id: 'unspecified', source: '0.0.0.0/32 · RFC 1122' },
  { version: 4, base: v4(255, 255, 255, 255), prefix: 32, id: 'broadcast', source: '255.255.255.255/32 · RFC 919' },
  { version: 4, base: v4(0, 0, 0, 0), prefix: 8, id: 'thisNetwork', source: '0.0.0.0/8 · RFC 1122' },
  { version: 4, base: v4(10, 0, 0, 0), prefix: 8, id: 'private', source: '10.0.0.0/8 · RFC 1918' },
  { version: 4, base: v4(100, 64, 0, 0), prefix: 10, id: 'cgnat', source: '100.64.0.0/10 · RFC 6598' },
  { version: 4, base: v4(127, 0, 0, 0), prefix: 8, id: 'loopback', source: '127.0.0.0/8 · RFC 1122' },
  { version: 4, base: v4(169, 254, 0, 0), prefix: 16, id: 'linkLocal', source: '169.254.0.0/16 · RFC 3927' },
  { version: 4, base: v4(172, 16, 0, 0), prefix: 12, id: 'private', source: '172.16.0.0/12 · RFC 1918' },
  { version: 4, base: v4(192, 0, 2, 0), prefix: 24, id: 'documentation', source: '192.0.2.0/24 · RFC 5737' },
  { version: 4, base: v4(192, 0, 0, 0), prefix: 24, id: 'ietf', source: '192.0.0.0/24 · RFC 6890' },
  { version: 4, base: v4(192, 168, 0, 0), prefix: 16, id: 'private', source: '192.168.0.0/16 · RFC 1918' },
  { version: 4, base: v4(198, 18, 0, 0), prefix: 15, id: 'benchmarking', source: '198.18.0.0/15 · RFC 2544' },
  { version: 4, base: v4(198, 51, 100, 0), prefix: 24, id: 'documentation', source: '198.51.100.0/24 · RFC 5737' },
  { version: 4, base: v4(203, 0, 113, 0), prefix: 24, id: 'documentation', source: '203.0.113.0/24 · RFC 5737' },
  { version: 4, base: v4(224, 0, 0, 0), prefix: 4, id: 'multicast', source: '224.0.0.0/4 · RFC 5771' },
  { version: 4, base: v4(240, 0, 0, 0), prefix: 4, id: 'reserved', source: '240.0.0.0/4 · RFC 1112' },
  { version: 6, base: 0n, prefix: 128, id: 'unspecified', source: '::/128 · RFC 4291' },
  { version: 6, base: 1n, prefix: 128, id: 'loopback', source: '::1/128 · RFC 4291' },
  { version: 6, base: v6('::ffff:0:0'), prefix: 96, id: 'ipv4Mapped', source: '::ffff:0:0/96 · RFC 4291' },
  { version: 6, base: v6('64:ff9b::'), prefix: 96, id: 'nat64', source: '64:ff9b::/96 · RFC 6052' },
  { version: 6, base: v6('100::'), prefix: 64, id: 'discard', source: '100::/64 · RFC 6666' },
  { version: 6, base: v6('2001:db8::'), prefix: 32, id: 'documentation', source: '2001:db8::/32 · RFC 3849' },
  { version: 6, base: v6('2001::'), prefix: 32, id: 'teredo', source: '2001::/32 · RFC 4380' },
  { version: 6, base: v6('2002::'), prefix: 16, id: 'sixToFour', source: '2002::/16 · RFC 3056' },
  { version: 6, base: v6('3fff::'), prefix: 20, id: 'documentation', source: '3fff::/20 · RFC 9637' },
  { version: 6, base: v6('fc00::'), prefix: 7, id: 'ula', source: 'fc00::/7 · RFC 4193' },
  { version: 6, base: v6('fe80::'), prefix: 10, id: 'linkLocal', source: 'fe80::/10 · RFC 4291' },
  { version: 6, base: v6('fec0::'), prefix: 10, id: 'siteLocal', source: 'fec0::/10 · RFC 3879' },
  { version: 6, base: v6('ff00::'), prefix: 8, id: 'multicast', source: 'ff00::/8 · RFC 4291' },
  { version: 6, base: v6('2000::'), prefix: 3, id: 'global', source: '2000::/3 · RFC 4291' },
]

export const useSubby = () => {
  const format = (version: SubbyVersion, value: bigint) =>
    version === 4 ? formatIpv4(value) : compressIpv6(value)

  /** IPv4 only: dotted binary, e.g. 11000000.10101000.00000001.00000001. */
  const toBinary = (value: bigint) =>
    [24n, 16n, 8n, 0n].map((shift) => ((value >> shift) & 0xffn).toString(2).padStart(8, '0')).join('.')

  /** IPv4 outside every special range is public; IPv6 outside them and 2000::/3 is reserved. */
  const classify = (version: SubbyVersion, value: bigint): SubbyType => {
    for (const r of RANGES) {
      if (r.version === version && (value & maskFor(version, r.prefix)) === r.base) {
        return { id: r.id, source: r.source }
      }
    }
    return version === 4 ? { id: 'global', source: '' } : { id: 'reserved', source: '' }
  }

  /**
   * Subnets of length `newPrefix` inside `net`, the first `limit` of them,
   * plus how many there are in total.
   */
  const split = (net: SubbyNetwork, newPrefix: number, limit = SUBBY_SPLIT_LIMIT) => {
    const bits = BITS[net.version]
    const total = 1n << BigInt(newPrefix - net.prefix)
    const step = 1n << BigInt(bits - newPrefix)
    const shown = total < BigInt(limit) ? Number(total) : limit
    const items = Array.from({ length: shown }, (_, i) => {
      const base = net.network + BigInt(i) * step
      return describe(net.version, base, newPrefix)
    })
    return { items, total, size: step }
  }

  /** Whether `other` (an address or a whole subnet) lies inside `net`. */
  const check = (net: SubbyNetwork, other: SubbyNetwork): SubbyCheck => {
    if (other.network < net.network || other.last > net.last) return { inside: false }
    if (other.total !== 1n) return { inside: true, role: null }
    const a = other.address
    if (net.hasBroadcast && a === net.network) return { inside: true, role: 'network' }
    if (net.hasBroadcast && a === net.last) return { inside: true, role: 'broadcast' }
    if (net.version === 6 && net.firstUsable !== net.network && a === net.network) {
      return { inside: true, role: 'anycast' }
    }
    return { inside: true, role: 'host' }
  }

  return { parseCidr, format, expand: expandIpv6, toBinary, classify, split, check, bits: (v: SubbyVersion) => BITS[v] }
}
