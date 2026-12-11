/**
 * useChmody
 *
 * Composable powering the Chmody tool: Unix permission modes as a
 * 12-bit number (setuid, setgid, sticky, then rwx for owner, group and
 * others), converted to and from octal (`755`, `4755`) and the symbolic
 * form `ls -l` prints (`rwsr-xr-x`), turned into `chmod` commands, and
 * described in plain language. Also computes what a umask leaves for
 * new files (666 minus the mask) and directories (777 minus the mask).
 *
 * Accepted input is deliberately what people copy from a terminal:
 * octal takes 1 to 4 digits, like chmod itself (`55` means 055), and
 * symbolic takes the 9 characters with an optional file-type letter in
 * front and an ACL/xattr marker (`.`, `+`, `@`) after, so a whole
 * `-rw-r--r--@` column from `ls -l` on macOS works.
 *
 * The symbolic command writes `u=…,g=…,o=…` with `s` inside `u=`/`g=`
 * for setuid/setgid, and the sticky bit as a separate `+t`: BSD and
 * macOS chmod ignore `t` when it comes with `o` alone, while `+t` works
 * on both BSD and GNU.
 *
 * `describe` returns translation keys, not sentences, so the UI can
 * phrase each part in 25 languages without gluing grammar together.
 */

export type ChmodyClass = 'owner' | 'group' | 'others'
export type ChmodyPerm = 'read' | 'write' | 'execute'
export type ChmodySpecial = 'setuid' | 'setgid' | 'sticky'
/** The rwx letters a class has, in order, or `none`. */
export type ChmodyCombo = 'none' | 'r' | 'w' | 'x' | 'rw' | 'rx' | 'wx' | 'rwx'
export type ChmodyWarning = 'worldWritable' | 'worldWritableSticky' | 'setidWritable'

export const CHMODY_CLASSES: ChmodyClass[] = ['owner', 'group', 'others']
export const CHMODY_PERMS: ChmodyPerm[] = ['read', 'write', 'execute']
export const CHMODY_SPECIALS: ChmodySpecial[] = ['setuid', 'setgid', 'sticky']
export const CHMODY_PRESETS = [0o644, 0o755, 0o600, 0o700, 0o1777, 0o777]

export interface ChmodyDescription {
  classes: { cls: ChmodyClass; combo: ChmodyCombo }[]
  specials: ChmodySpecial[]
  /** Special bits shown in capitals (S, T): set without the execute bit beside them. */
  inactive: ChmodySpecial[]
  warnings: ChmodyWarning[]
}

const SPECIAL_BITS: Record<ChmodySpecial, number> = { setuid: 0o4000, setgid: 0o2000, sticky: 0o1000 }
const LETTERS = ['r', 'w', 'x']

const permBit = (cls: ChmodyClass, perm: ChmodyPerm): number =>
  (4 >> CHMODY_PERMS.indexOf(perm)) << (3 * (2 - CHMODY_CLASSES.indexOf(cls)))

const specialBit = (special: ChmodySpecial): number => SPECIAL_BITS[special]

/** Three digits, or four when a special bit is set. */
const formatOctal = (mode: number): string => mode.toString(8).padStart(mode > 0o777 ? 4 : 3, '0')

const parseOctal = (raw: string): number | null => {
  const s = raw.trim()
  return /^[0-7]{1,4}$/.test(s) ? parseInt(s, 8) : null
}

/** `rwxr-xr-x`, with s/S for setuid and setgid and t/T for sticky. */
const formatSymbolic = (mode: number): string => {
  let out = ''
  CHMODY_CLASSES.forEach((cls, i) => {
    const r = mode & permBit(cls, 'read') ? 'r' : '-'
    const w = mode & permBit(cls, 'write') ? 'w' : '-'
    const x = (mode & permBit(cls, 'execute')) !== 0
    const special = mode & specialBit(CHMODY_SPECIALS[i])
    const on = i === 2 ? 't' : 's'
    out += r + w + (special ? (x ? on : on.toUpperCase()) : x ? 'x' : '-')
  })
  return out
}

const SYMBOLIC_RE = /^[-dlcbps]?([r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-])[.+@]?$/

const parseSymbolic = (raw: string): number | null => {
  const m = SYMBOLIC_RE.exec(raw.trim())
  if (!m) return null
  const s = m[1]
  let mode = 0
  for (let i = 0; i < 9; i++) {
    const c = s[i]
    const cls = CHMODY_CLASSES[Math.floor(i / 3)]
    if (c === '-') continue
    if (c === 'r' || c === 'w' || c === 'x') mode |= permBit(cls, CHMODY_PERMS[i % 3])
    else {
      mode |= specialBit(CHMODY_SPECIALS[Math.floor(i / 3)])
      if (c === 's' || c === 't') mode |= permBit(cls, 'execute')
    }
  }
  return mode
}

/** A umask is at most 777; a fourth digit is accepted only as a leading 0. */
const parseUmask = (raw: string): number | null => {
  const value = parseOctal(raw)
  return value !== null && value <= 0o777 ? value : null
}

/** What `open()` with 666 and `mkdir()` with 777 end up as under this umask. */
const applyUmask = (umask: number): { file: number; dir: number } => ({
  file: 0o666 & ~umask,
  dir: 0o777 & ~umask,
})

/** Leaves plain paths alone and single-quotes anything the shell would split or expand. */
const shellQuote = (s: string): string =>
  /^[\p{L}\p{M}\p{N}_@%+=:,./~-]+$/u.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`

const octalCommand = (mode: number, target: string): string =>
  `chmod ${formatOctal(mode)} ${shellQuote(target)}`

const symbolicCommand = (mode: number, target: string): string => {
  const parts = CHMODY_CLASSES.map((cls, i) => {
    let perms = CHMODY_PERMS.map((p, j) => (mode & permBit(cls, p) ? LETTERS[j] : '')).join('')
    if (i < 2 && mode & specialBit(CHMODY_SPECIALS[i])) perms += 's'
    return `${'ugo'[i]}=${perms}`
  })
  if (mode & specialBit('sticky')) parts.push('+t')
  return `chmod ${parts.join(',')} ${shellQuote(target)}`
}

const describe = (mode: number): ChmodyDescription => {
  const has = (cls: ChmodyClass, perm: ChmodyPerm) => (mode & permBit(cls, perm)) !== 0
  const classes = CHMODY_CLASSES.map((cls) => {
    const letters = CHMODY_PERMS.map((p, j) => (has(cls, p) ? LETTERS[j] : '')).join('')
    return { cls, combo: (letters || 'none') as ChmodyCombo }
  })
  const specials = CHMODY_SPECIALS.filter((s) => mode & specialBit(s))
  const inactive = specials.filter((s) => !has(CHMODY_CLASSES[CHMODY_SPECIALS.indexOf(s)], 'execute'))

  const warnings: ChmodyWarning[] = []
  if (has('others', 'write')) {
    warnings.push(specials.includes('sticky') ? 'worldWritableSticky' : 'worldWritable')
  }
  // Whoever can rewrite a setuid/setgid program runs code as its owner or group.
  const setuid = specials.includes('setuid')
  const setgid = specials.includes('setgid')
  if ((setuid || setgid) && (has('others', 'write') || (setuid && has('group', 'write')))) {
    warnings.push('setidWritable')
  }
  return { classes, specials, inactive, warnings }
}

export const useChmody = () => ({
  permBit,
  specialBit,
  formatOctal,
  parseOctal,
  formatSymbolic,
  parseSymbolic,
  parseUmask,
  applyUmask,
  shellQuote,
  octalCommand,
  symbolicCommand,
  describe,
})
