/**
 * useTotpy
 *
 * Composable powering the Totpy tool: time-based one-time passwords
 * (TOTP, RFC 6238) built on HOTP (RFC 4226), with the HMAC done by Web
 * Crypto. It reads a Base32 secret or an `otpauth://totp/` URI, and it
 * creates random secrets and otpauth URIs, plus their QR code, for
 * testing a 2FA setup.
 *
 * Base32 input is forgiving: services print secrets lowercase, in
 * groups of four and without the `=` padding, so case, spaces, hyphens
 * and padding are ignored. Anything else outside A–Z and 2–7 is an
 * error rather than silently dropped.
 *
 * otpauth URIs follow Google's Key Uri Format and are split by hand,
 * because `URL` keeps a non-special scheme's host as typed (`TOTP` vs
 * `totp`) and leaves the label to decode anyway. The label is
 * `Issuer:Account` or just `Account`; an `issuer` parameter wins over
 * the label's prefix. Digits 6 to 8 are accepted (RFC 4226 allows 7,
 * though apps use 6 or 8) and the period must be 1 to 3600 seconds.
 *
 * New secrets are 20 random bytes (160 bits), RFC 4226's recommended
 * length, whatever the algorithm: authenticator apps take any length,
 * and switching algorithm then doesn't change the secret.
 *
 * `qrcode` is loaded with `import()` the first time a QR is drawn.
 */

export type TotpyAlgorithm = 'SHA1' | 'SHA256' | 'SHA512'

export const TOTPY_ALGORITHMS: TotpyAlgorithm[] = ['SHA1', 'SHA256', 'SHA512']

/** Digit counts offered in the UI; URIs may also carry 7. */
export const TOTPY_DIGITS = [6, 8]

export const TOTPY_MAX_PERIOD = 3600

/** A TOTP account as written in an otpauth URI. */
export interface TotpyAccount {
  /** Base32, uppercase, no spaces or padding. */
  secret: string
  issuer: string
  account: string
  algorithm: TotpyAlgorithm
  digits: number
  period: number
}

/**
 * Error codes thrown as `Error(code)`; each one maps to a translated
 * message under `totpy.errors`.
 */
export type TotpyErrorCode = 'secret' | 'uri' | 'hotp' | 'noSecret' | 'algorithm' | 'digits' | 'period'

export const TOTPY_ERROR_CODES: TotpyErrorCode[] = [
  'secret',
  'uri',
  'hotp',
  'noSecret',
  'algorithm',
  'digits',
  'period',
]

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

const HASHES: Record<TotpyAlgorithm, string> = {
  SHA1: 'SHA-1',
  SHA256: 'SHA-256',
  SHA512: 'SHA-512',
}

function fail(code: TotpyErrorCode): never {
  throw new Error(code)
}

const cleanSecret = (text: string) => text.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '')

const base32Decode = (text: string): Uint8Array<ArrayBuffer> => {
  const clean = cleanSecret(text)
  if (!/^[A-Z2-7]+$/.test(clean)) fail('secret')
  const out = new Uint8Array(Math.floor((clean.length * 5) / 8))
  let bits = 0
  let value = 0
  let i = 0
  for (const ch of clean) {
    value = ((value << 5) | BASE32_ALPHABET.indexOf(ch)) & 0xfff
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out[i++] = (value >>> bits) & 0xff
    }
  }
  // A lone character can't carry a whole byte of key.
  if (out.length === 0) fail('secret')
  return out
}

const base32Encode = (bytes: Uint8Array): string => {
  let out = ''
  let bits = 0
  let value = 0
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += BASE32_ALPHABET[(value >>> bits) & 31]
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  return out
}

const decodeLabelPart = (s: string): string => {
  try {
    return decodeURIComponent(s).trim()
  } catch {
    return s.trim()
  }
}

export const useTotpy = () => {
  /** Decode a Base32 secret into key bytes. Throws `secret`. */
  const decodeSecret = (text: string): Uint8Array<ArrayBuffer> => base32Decode(text)

  /** Validate a Base32 secret and return it uppercase, unspaced, unpadded. Throws `secret`. */
  const normalizeSecret = (text: string): string => {
    base32Decode(text)
    return cleanSecret(text)
  }

  /** Parse an `otpauth://totp/...` URI. Throws one of {@link TOTPY_ERROR_CODES}. */
  const parseUri = (uri: string): TotpyAccount => {
    const match = /^otpauth:\/\/([^/?#]+)\/([^?#]*)(?:\?([^#]*))?/i.exec(uri.trim())
    if (!match) return fail('uri')
    const type = match[1].toLowerCase()
    if (type === 'hotp') fail('hotp')
    if (type !== 'totp') fail('uri')

    const params = new URLSearchParams(match[3] ?? '')
    const rawSecret = params.get('secret')
    if (!rawSecret) fail('noSecret')
    const secret = normalizeSecret(rawSecret)

    const label = match[2]
    const sep = label.search(/:|%3A/i)
    const labelIssuer = sep >= 0 ? decodeLabelPart(label.slice(0, sep)) : ''
    const account = decodeLabelPart(sep >= 0 ? label.slice(label[sep] === ':' ? sep + 1 : sep + 3) : label)
    const issuer = params.get('issuer')?.trim() || labelIssuer

    const algorithm = (params.get('algorithm') ?? 'SHA1').toUpperCase().replace('-', '')
    if (!TOTPY_ALGORITHMS.includes(algorithm as TotpyAlgorithm)) fail('algorithm')

    const digitsRaw = params.get('digits') ?? '6'
    const digits = Number(digitsRaw)
    if (!/^\d+$/.test(digitsRaw) || digits < 6 || digits > 8) fail('digits')

    const periodRaw = params.get('period') ?? '30'
    const period = Number(periodRaw)
    if (!/^\d+$/.test(periodRaw) || period < 1 || period > TOTPY_MAX_PERIOD) fail('period')

    return { secret, issuer, account, algorithm: algorithm as TotpyAlgorithm, digits, period }
  }

  /** RFC 4226 HOTP value for one counter, zero-padded to `digits`. */
  const hotp = async (
    key: Uint8Array<ArrayBuffer>,
    counter: number,
    algorithm: TotpyAlgorithm,
    digits: number,
  ): Promise<string> => {
    const message = new Uint8Array(8)
    const view = new DataView(message.buffer)
    // 64-bit big-endian counter, split because bitwise ops stop at 32 bits.
    view.setUint32(0, Math.floor(counter / 2 ** 32))
    view.setUint32(4, counter >>> 0)
    const hmacKey = await crypto.subtle.importKey(
      'raw',
      key,
      { name: 'HMAC', hash: HASHES[algorithm] },
      false,
      ['sign'],
    )
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, message))
    // Dynamic truncation (RFC 4226 §5.3).
    const offset = mac[mac.length - 1] & 0x0f
    const binary =
      ((mac[offset] & 0x7f) << 24) |
      (mac[offset + 1] << 16) |
      (mac[offset + 2] << 8) |
      mac[offset + 3]
    return String(binary % 10 ** digits).padStart(digits, '0')
  }

  /** RFC 6238 time step for a Unix time in milliseconds (T0 = 0). */
  const counterAt = (timeMs: number, period: number): number =>
    Math.floor(timeMs / 1000 / period)

  /** TOTP value at a Unix time in milliseconds. */
  const totp = (
    key: Uint8Array<ArrayBuffer>,
    timeMs: number,
    algorithm: TotpyAlgorithm,
    digits: number,
    period: number,
  ): Promise<string> => hotp(key, counterAt(timeMs, period), algorithm, digits)

  /** A new random 160-bit secret in Base32. */
  const randomSecret = (): string => base32Encode(crypto.getRandomValues(new Uint8Array(20)))

  /**
   * Build an otpauth URI in Google's Key Uri Format. Colons are dropped
   * from issuer and account: the format forbids them, since a colon,
   * even encoded as %3A, is what separates the two.
   */
  const buildUri = (a: TotpyAccount): string => {
    const issuer = a.issuer.replace(/:/g, '').trim()
    const account = a.account.replace(/:/g, '').trim()
    const label = issuer
      ? `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
      : encodeURIComponent(account)
    const params = new URLSearchParams({ secret: a.secret })
    if (issuer) params.set('issuer', issuer)
    params.set('algorithm', a.algorithm)
    params.set('digits', String(a.digits))
    params.set('period', String(a.period))
    // URLSearchParams writes spaces as "+", which some apps show literally.
    return `otpauth://totp/${label}?${params.toString().replace(/\+/g, '%20')}`
  }

  /** The URI as an SVG QR code. */
  const qrSvg = async (uri: string): Promise<string> => {
    const QRCode = (await import('qrcode')).default
    return QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 })
  }

  return { decodeSecret, normalizeSecret, parseUri, hotp, counterAt, totp, randomSecret, buildUri, qrSvg }
}
