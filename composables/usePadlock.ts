/**
 * usePadlock
 *
 * Composable powering the Padlock tool: password-based encryption of
 * text and files with Web Crypto. AES-256-GCM, with the key derived
 * from the password by PBKDF2-HMAC-SHA-256 at 600 000 iterations
 * (OWASP's current recommendation), a random 16-byte salt and a random
 * 12-byte IV for every message. The password is NFC-normalised before
 * UTF-8 encoding, so the same password typed on two systems that
 * compose accents differently still opens the file.
 *
 * Container format, version 1. Once a file is out there it has to stay
 * decryptable forever, so the container records how it was made and
 * the decoder reads every parameter back from it instead of assuming
 * today's defaults. Integers are big-endian.
 *
 *   offset   size  field
 *   0        7     magic, ASCII "PADLOCK"
 *   7        1     format version, 0x01
 *   8        1     KDF id, 0x01 = PBKDF2-HMAC-SHA-256
 *   9        4     PBKDF2 iterations (uint32)
 *   13       1     salt length S
 *   14       S     salt
 *   14+S     1     cipher id, 0x01 = AES-256-GCM with a 128-bit tag
 *   15+S     1     IV length V
 *   16+S     V     IV
 *   16+S+V   ...   ciphertext, ending with the 16-byte GCM tag
 *
 * Bytes 9..13+S are the parameters of KDF 0x01; another KDF would get a
 * new id and its own parameter layout. The whole header (bytes 0 to
 * 15+S+V) is the GCM additional authenticated data, so changing any of
 * it, even a byte the key doesn't depend on, makes decryption fail.
 *
 * The decoder rejects parameters outside generous bounds before doing
 * any work: iterations 1..10 000 000 (a hostile header could otherwise
 * ask for four billion rounds and keep the tab busy for hours), salt
 * 8..64 bytes, IV 12..32 bytes. Unknown versions, KDFs or ciphers are
 * reported as unsupported rather than guessed at.
 *
 * The plaintext inside the ciphertext carries what the file was, so the
 * original name and MIME type never sit in the clear:
 *
 *   0        1     kind, 0x01 = UTF-8 text, 0x02 = file
 *   1        2     name length N (uint16), 0 for text
 *   3        N     file name, UTF-8
 *   3+N      2     MIME type length M (uint16), 0 for text
 *   5+N      M     MIME type, UTF-8
 *   5+N+M    ...   content
 *
 * Text mode wraps the same container in single-line Base64 behind the
 * prefix "PADLOCK:", which survives chat apps and email; line breaks
 * and URL-safe Base64 are tolerated on the way back in. Decryption
 * takes either form, pasted or as a file, and the payload kind decides
 * whether the result is shown as text or offered as a download.
 *
 * Encrypted files get a random name such as `padlock-3f9a1c.padlock`
 * (`suggestName`) instead of the original one plus an extension: a
 * name like `2025-tax-return.pdf.padlock` tells anyone who sees the
 * file what's inside. The real name comes back on decryption.
 *
 * Everything happens in memory (Web Crypto has no streaming AES-GCM),
 * and a file briefly exists three times over (source, payload,
 * ciphertext), hence `PADLOCK_MAX_BYTES`.
 */

/** Payload recovered by {@link usePadlock}'s `decrypt`. */
export type PadlockPayload =
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; type: string; data: Uint8Array<ArrayBuffer> }

/** Coarse password strength buckets for the UI hint. */
export type PadlockStrength = 'weak' | 'fair' | 'good' | 'strong'

/**
 * Error codes thrown as `Error(code)`; each one maps to a translated
 * message under `padlock.errors`.
 */
export type PadlockErrorCode =
  | 'notPadlock'
  | 'unsupported'
  | 'damaged'
  | 'truncated'
  | 'decrypt'
  | 'tooLarge'

export const PADLOCK_ERROR_CODES: PadlockErrorCode[] = [
  'notPadlock',
  'unsupported',
  'damaged',
  'truncated',
  'decrypt',
  'tooLarge',
]

/** PBKDF2 rounds for new files. Old files carry their own count. */
export const PADLOCK_ITERATIONS = 600_000

/** Largest file Padlock will encrypt. */
export const PADLOCK_MAX_BYTES = 256 * 1024 * 1024

const MAGIC = [0x50, 0x41, 0x44, 0x4c, 0x4f, 0x43, 0x4b] // "PADLOCK"
const VERSION = 0x01
const KDF_PBKDF2_SHA256 = 0x01
const CIPHER_AES_256_GCM = 0x01
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const ARMOR_PREFIX = 'PADLOCK:'

const MAX_ITERATIONS = 10_000_000
const SALT_RANGE = [8, 64]
const IV_RANGE = [12, 32]

/** An armored maximum-size file, plus room for the header and the prefix. */
const MAX_INPUT_BYTES = Math.ceil((PADLOCK_MAX_BYTES * 4) / 3) + 1024 * 1024

const KIND_TEXT = 0x01
const KIND_FILE = 0x02

function fail(code: PadlockErrorCode): never {
  throw new Error(code)
}

const utf8 = (s: string) => new TextEncoder().encode(s)

const deriveKey = async (
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> => {
  const base = await crypto.subtle.importKey(
    'raw',
    utf8(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const buildHeader = (
  iterations: number,
  salt: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> => {
  const header = new Uint8Array(16 + salt.length + iv.length)
  const view = new DataView(header.buffer)
  header.set(MAGIC, 0)
  header[7] = VERSION
  header[8] = KDF_PBKDF2_SHA256
  view.setUint32(9, iterations)
  header[13] = salt.length
  header.set(salt, 14)
  header[14 + salt.length] = CIPHER_AES_256_GCM
  header[15 + salt.length] = iv.length
  header.set(iv, 16 + salt.length)
  return header
}

const hasMagic = (bytes: Uint8Array) =>
  bytes.length >= MAGIC.length && MAGIC.every((b, i) => bytes[i] === b)

/** Parse and bound-check a version 1 header; never trusts a length blindly. */
const readHeader = (bytes: Uint8Array<ArrayBuffer>) => {
  if (!hasMagic(bytes)) fail('notPadlock')
  if (bytes.length < 8) fail('truncated')
  if (bytes[7] !== VERSION) fail('unsupported')

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let p = 8
  const need = (n: number) => {
    if (bytes.length < p + n) fail('truncated')
  }

  need(1)
  if (bytes[p++] !== KDF_PBKDF2_SHA256) fail('unsupported')
  need(5)
  const iterations = view.getUint32(p)
  p += 4
  const saltLength = bytes[p++]
  if (iterations < 1 || iterations > MAX_ITERATIONS) fail('damaged')
  if (saltLength < SALT_RANGE[0] || saltLength > SALT_RANGE[1]) fail('damaged')
  need(saltLength)
  const salt = bytes.slice(p, p + saltLength)
  p += saltLength

  need(2)
  if (bytes[p++] !== CIPHER_AES_256_GCM) fail('unsupported')
  const ivLength = bytes[p++]
  if (ivLength < IV_RANGE[0] || ivLength > IV_RANGE[1]) fail('damaged')
  need(ivLength)
  const iv = bytes.slice(p, p + ivLength)
  p += ivLength

  need(TAG_BYTES)
  return { header: bytes.subarray(0, p), body: bytes.subarray(p), iterations, salt, iv }
}

const packPayload = (
  kind: number,
  name: string,
  type: string,
  content: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> => {
  const nameBytes = utf8(name)
  const typeBytes = utf8(type)
  const out = new Uint8Array(5 + nameBytes.length + typeBytes.length + content.length)
  const view = new DataView(out.buffer)
  out[0] = kind
  view.setUint16(1, nameBytes.length)
  out.set(nameBytes, 3)
  view.setUint16(3 + nameBytes.length, typeBytes.length)
  out.set(typeBytes, 5 + nameBytes.length)
  out.set(content, 5 + nameBytes.length + typeBytes.length)
  return out
}

/**
 * Only reached after GCM has authenticated the data, so a bad layout
 * means whoever encrypted it wrote a broken payload.
 */
const unpackPayload = (plain: Uint8Array<ArrayBuffer>): PadlockPayload => {
  const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength)
  const decoder = new TextDecoder()
  if (plain.length < 5) fail('damaged')
  const kind = plain[0]
  const nameLength = view.getUint16(1)
  if (plain.length < 5 + nameLength) fail('damaged')
  const typeLength = view.getUint16(3 + nameLength)
  const start = 5 + nameLength + typeLength
  if (plain.length < start) fail('damaged')
  const content = plain.subarray(start)

  if (kind === KIND_TEXT) return { kind: 'text', text: decoder.decode(content) }
  if (kind === KIND_FILE) {
    return {
      kind: 'file',
      name: decoder.decode(plain.subarray(3, 3 + nameLength)),
      type: decoder.decode(plain.subarray(5 + nameLength, start)),
      data: content,
    }
  }
  return fail('damaged')
}

const seal = async (
  payload: Uint8Array<ArrayBuffer>,
  password: string,
): Promise<{ header: Uint8Array<ArrayBuffer>; ciphertext: Uint8Array<ArrayBuffer> }> => {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const header = buildHeader(PADLOCK_ITERATIONS, salt, iv)
  const key = await deriveKey(password, salt, PADLOCK_ITERATIONS)
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: header, tagLength: TAG_BYTES * 8 },
    key,
    payload,
  )
  return { header, ciphertext: new Uint8Array(ciphertext) }
}

const toBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  // Chunked: spreading a large array into fromCharCode overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** Strip the optional prefix and whitespace, accept URL-safe Base64 too. */
const unarmor = (text: string): Uint8Array<ArrayBuffer> => {
  let s = text.trim()
  if (s.slice(0, ARMOR_PREFIX.length).toUpperCase() === ARMOR_PREFIX) {
    s = s.slice(ARMOR_PREFIX.length)
  }
  s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  if (!s || !/^[A-Za-z0-9+/]+$/.test(s) || s.length % 4 === 1) fail('notPadlock')
  const binary = atob(s + '='.repeat((4 - (s.length % 4)) % 4))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  if (!hasMagic(bytes)) fail('notPadlock')
  return bytes
}

/**
 * Character-class entropy estimate, with repeated and consecutive
 * characters ("aaaa", "1234", "abcd") counted at a quarter: they are
 * the first thing a cracker tries. Deliberately simple: it's a nudge,
 * not a guarantee.
 */
const estimateBits = (password: string): number => {
  const chars = [...password]
  if (chars.length === 0) return 0
  let pool = 0
  if (/[a-z]/.test(password)) pool += 26
  if (/[A-Z]/.test(password)) pool += 26
  if (/[0-9]/.test(password)) pool += 10
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33
  let effective = 1
  for (let i = 1; i < chars.length; i++) {
    const step = Math.abs(chars[i].codePointAt(0)! - chars[i - 1].codePointAt(0)!)
    effective += step <= 1 ? 0.25 : 1
  }
  return effective * Math.log2(pool)
}

export const usePadlock = () => {
  /** Encrypt a text into a single-line `PADLOCK:` Base64 string. */
  const encryptText = async (text: string, password: string): Promise<string> => {
    const { header, ciphertext } = await seal(packPayload(KIND_TEXT, '', '', utf8(text)), password)
    const container = new Uint8Array(header.length + ciphertext.length)
    container.set(header)
    container.set(ciphertext, header.length)
    return ARMOR_PREFIX + toBase64(container)
  }

  /** Encrypt a file, its name and its MIME type into a binary container. */
  const encryptFile = async (file: File, password: string): Promise<Blob> => {
    if (file.size > PADLOCK_MAX_BYTES) fail('tooLarge')
    const content = new Uint8Array(await file.arrayBuffer())
    const { header, ciphertext } = await seal(
      packPayload(KIND_FILE, file.name, file.type, content),
      password,
    )
    return new Blob([header, ciphertext], { type: 'application/octet-stream' })
  }

  /**
   * Decrypt pasted text or a dropped file. A file may hold the binary
   * container or an armored message saved as text; the magic bytes
   * tell them apart. Throws one of {@link PADLOCK_ERROR_CODES}.
   */
  const decrypt = async (input: string | Blob, password: string): Promise<PadlockPayload> => {
    let bytes: Uint8Array<ArrayBuffer>
    if (typeof input === 'string') {
      bytes = unarmor(input)
    } else {
      if (input.size > MAX_INPUT_BYTES) fail('tooLarge')
      const raw = new Uint8Array(await input.arrayBuffer())
      // Sniff the start before decoding a possibly huge file as text.
      // The armor prefix begins with the magic itself, so it goes first;
      // "UEFETE9DS" is how Base64 of the magic starts.
      const head = new TextDecoder().decode(raw.subarray(0, 32)).trimStart().toUpperCase()
      bytes =
        head.startsWith(ARMOR_PREFIX) || head.startsWith('UEFETE9DS')
          ? unarmor(new TextDecoder().decode(raw))
          : raw
    }

    const { header, body, iterations, salt, iv } = readHeader(bytes)
    const key = await deriveKey(password, salt, iterations)
    let plain: ArrayBuffer
    try {
      plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: header, tagLength: TAG_BYTES * 8 },
        key,
        body,
      )
    } catch {
      // GCM can't tell a wrong password from altered bytes: both fail the tag.
      return fail('decrypt')
    }
    return unpackPayload(new Uint8Array(plain))
  }

  /** Strength bucket for the password hint. */
  const strength = (password: string): PadlockStrength => {
    const bits = estimateBits(password)
    if (bits < 50) return 'weak'
    if (bits < 70) return 'fair'
    if (bits < 90) return 'good'
    return 'strong'
  }

  /** A download name that says nothing about the contents. */
  const suggestName = (): string => {
    const hex = Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    return `padlock-${hex}.padlock`
  }

  return { encryptText, encryptFile, decrypt, strength, suggestName }
}
