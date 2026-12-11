/**
 * useMocky
 *
 * Composable powering the Mocky tool: generates rows of fake test data
 * from a list of typed columns and writes them as JSON, CSV or SQL
 * INSERT statements.
 *
 * Reproducible by design. Every column draws from its own PRNG stream
 * (Randy's `makeRng`, mulberry32) seeded with the user's seed plus the
 * column's position, and people and places come from a shared per-row
 * stream. So the same seed and columns always give the same table, row
 * N is the same whether 10 or 100 000 rows are generated (the preview is
 * a prefix of the download), and editing one column leaves the others
 * untouched. Each cell also rolls for "empty" before its value, always,
 * so changing a column's empty percentage blanks cells without
 * reshuffling the rest.
 *
 * One person and one place per row: first name, last name, full name,
 * email and username describe the same person, and city and postal code
 * agree. Spanish people get two surnames. The datasets are deliberately
 * small: a few dozen names, surnames, streets and cities for Spain and
 * the United States.
 *
 * Generated data must never reach a real person:
 * - emails only use example.com, example.org and example.net, reserved
 *   for documentation by RFC 2606;
 * - phone numbers only use 555-0100 to 555-0199, the block NANPA keeps
 *   for fiction in every North American area code. Spain has no such
 *   range, and invented Spanish numbers could ring a real line, so both
 *   regions use it;
 * - IP addresses come from the documentation blocks of RFC 5737.
 */
import { makeRng } from '~/composables/useRandy'

export type MockyFieldType =
  | 'rowNumber'
  | 'firstName'
  | 'lastName'
  | 'fullName'
  | 'email'
  | 'username'
  | 'phone'
  | 'street'
  | 'city'
  | 'postalCode'
  | 'country'
  | 'company'
  | 'integer'
  | 'decimal'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'uuid'
  | 'hexColor'
  | 'ipv4'
  | 'sentence'
  | 'list'

/** Field types grouped for the type picker, in display order. */
export const MOCKY_FIELD_GROUPS: { id: string; types: MockyFieldType[] }[] = [
  { id: 'person', types: ['firstName', 'lastName', 'fullName', 'email', 'username', 'phone'] },
  { id: 'address', types: ['street', 'city', 'postalCode', 'country', 'company'] },
  { id: 'numbers', types: ['rowNumber', 'integer', 'decimal', 'boolean', 'date', 'datetime'] },
  { id: 'other', types: ['uuid', 'hexColor', 'ipv4', 'sentence', 'list'] },
]

export type MockyRegion = 'es' | 'en'
export type MockyFormat = 'json' | 'csv' | 'sql'
export type MockyDialect = 'postgres' | 'mysql' | 'sqlserver'
export type MockyValue = string | number | boolean | null

/**
 * One column. Options are flat so the UI can bind them directly; each
 * type reads only the ones it needs (`min` doubles as the start value of
 * a row number).
 */
export interface MockyColumn {
  id: string
  name: string
  type: MockyFieldType
  min: number
  max: number
  decimals: number
  /** Dates as YYYY-MM-DD, inclusive. */
  from: string
  to: string
  /** One value per line. */
  list: string
  /** Percentage of cells left empty (null). */
  blank: number
}

export interface MockyTable {
  names: string[]
  rows: MockyValue[][]
}

export type MockyError =
  | { code: 'noColumns' }
  | { code: 'emptyList' | 'badDates'; column: string }

export const MOCKY_MAX_ROWS = 100000

const DEFAULT_NAMES: Record<MockyFieldType, string> = {
  rowNumber: 'id',
  firstName: 'first_name',
  lastName: 'last_name',
  fullName: 'full_name',
  email: 'email',
  username: 'username',
  phone: 'phone',
  street: 'street',
  city: 'city',
  postalCode: 'postal_code',
  country: 'country',
  company: 'company',
  integer: 'quantity',
  decimal: 'amount',
  boolean: 'active',
  date: 'date',
  datetime: 'created_at',
  uuid: 'uuid',
  hexColor: 'color',
  ipv4: 'ip_address',
  sentence: 'description',
  list: 'category',
}

/** Options a fresh column of each type starts with. */
const TYPE_DEFAULTS: Partial<Record<MockyFieldType, Partial<MockyColumn>>> = {
  rowNumber: { min: 1 },
  integer: { min: 1, max: 100 },
  decimal: { min: 0, max: 1000, decimals: 2 },
  date: { from: '2000-01-01', to: '2025-12-31' },
  datetime: { from: '2024-01-01', to: '2025-12-31' },
  list: { list: 'A\nB\nC' },
}

interface RegionData {
  first: string[]
  last: string[]
  twoSurnames: boolean
  streets: string[]
  street: (rng: () => number, name: string) => string
  /** [city, postal code prefix]. */
  cities: [string, string][]
  postalDigits: number
  companies: string[]
}

const pickFrom = <T>(rng: () => number, list: readonly T[]): T => list[Math.floor(rng() * list.length)]
const intIn = (rng: () => number, a: number, b: number): number => a + Math.floor(rng() * (b - a + 1))
const pad = (n: number, width: number): string => String(n).padStart(width, '0')

const REGIONS: Record<MockyRegion, RegionData> = {
  es: {
    first: [
      'María', 'Carmen', 'Ana', 'Laura', 'Lucía', 'Marta', 'Elena', 'Paula', 'Sara', 'Isabel',
      'Cristina', 'Sofía', 'Julia', 'Irene', 'Alba', 'Nuria', 'Raquel', 'Pilar', 'Rocío', 'Andrea',
      'Antonio', 'José', 'Manuel', 'Francisco', 'David', 'Juan', 'Javier', 'Daniel', 'Carlos', 'Miguel',
      'Alejandro', 'Pablo', 'Sergio', 'Jorge', 'Álvaro', 'Diego', 'Raúl', 'Adrián', 'Hugo', 'Lucas',
    ],
    last: [
      'García', 'Rodríguez', 'González', 'Fernández', 'López', 'Martínez', 'Sánchez', 'Pérez',
      'Gómez', 'Martín', 'Jiménez', 'Ruiz', 'Hernández', 'Díaz', 'Moreno', 'Muñoz', 'Álvarez',
      'Romero', 'Alonso', 'Gutiérrez', 'Navarro', 'Torres', 'Domínguez', 'Vázquez', 'Ramos', 'Gil',
      'Ramírez', 'Serrano', 'Blanco', 'Molina', 'Castro', 'Ortega', 'Rubio', 'Marín', 'Sanz',
      'Iglesias', 'Núñez', 'Medina', 'Garrido', 'Cortés',
    ],
    twoSurnames: true,
    streets: [
      'Calle Mayor', 'Calle Real', 'Avenida de la Paz', 'Calle del Sol', 'Calle de Cervantes',
      'Calle de Alcalá', 'Avenida de la Constitución', 'Calle de Goya', 'Calle del Carmen',
      'Plaza de San Juan', 'Paseo de la Estación', 'Calle de las Flores', 'Paseo del Mar',
      'Plaza de la Iglesia', 'Calle de Colón', 'Calle de Velázquez', 'Avenida de la Libertad',
      'Camino del Río', 'Plaza de Santa Ana', 'Calle de Picasso', 'Calle Nueva', 'Calle Ancha',
      'Paseo del Prado', 'Ronda de la Luna',
    ],
    street: (rng, name) => `${name}, ${intIn(rng, 1, 150)}`,
    cities: [
      ['Madrid', '28'], ['Barcelona', '08'], ['Valencia', '46'], ['Sevilla', '41'], ['Zaragoza', '50'],
      ['Málaga', '29'], ['Murcia', '30'], ['Palma', '07'], ['Las Palmas de Gran Canaria', '35'],
      ['Bilbao', '48'], ['Alicante', '03'], ['Córdoba', '14'], ['Valladolid', '47'], ['Vigo', '36'],
      ['Gijón', '33'], ['Granada', '18'], ['A Coruña', '15'], ['Vitoria-Gasteiz', '01'],
      ['Santander', '39'], ['Pamplona', '31'], ['Salamanca', '37'], ['Toledo', '45'], ['Cádiz', '11'],
      ['Burgos', '09'], ['León', '24'], ['Logroño', '26'], ['Badajoz', '06'], ['Huesca', '22'],
    ],
    postalDigits: 3,
    companies: [
      '{L} S.L.', '{L} S.A.', '{L} y Asociados', 'Grupo {L}', 'Construcciones {L}',
      'Distribuciones {L} S.L.', 'Talleres {L}', 'Transportes {L} S.A.', '{L} y {L2} Abogados',
      'Soluciones {L} S.L.',
    ],
  },
  en: {
    first: [
      'James', 'Mary', 'John', 'Patricia', 'Robert', 'Jennifer', 'Michael', 'Linda', 'William',
      'Elizabeth', 'David', 'Barbara', 'Richard', 'Susan', 'Joseph', 'Jessica', 'Thomas', 'Sarah',
      'Charles', 'Karen', 'Daniel', 'Emily', 'Matthew', 'Olivia', 'Anthony', 'Emma', 'Mark',
      'Sophia', 'Andrew', 'Grace', 'Ryan', 'Chloe', 'Ethan', 'Ava', 'Noah', 'Mia', 'Liam', 'Harper',
      'Lucas', 'Ella',
    ],
    last: [
      'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Wilson',
      'Anderson', 'Taylor', 'Thomas', 'Moore', 'Jackson', 'Martin', 'Lee', 'Thompson', 'White',
      'Harris', 'Clark', 'Lewis', 'Robinson', 'Walker', 'Young', 'Allen', 'King', 'Wright', 'Scott',
      'Hill', 'Green', 'Adams', 'Baker', 'Nelson', 'Carter', 'Mitchell', 'Roberts', 'Turner',
      'Phillips', 'Campbell', 'Parker',
    ],
    twoSurnames: false,
    streets: [
      'Oak', 'Maple', 'Pine', 'Cedar', 'Elm', 'Washington', 'Lake', 'Hill', 'Main', 'Park', 'Sunset',
      'Lincoln', 'Jefferson', 'Highland', 'River', 'Spring', 'Church', 'Willow', 'Chestnut',
      'Franklin', 'Madison', 'Walnut', 'Meadow', 'Ridge',
    ],
    street: (rng, name) =>
      `${intIn(rng, 1, 9999)} ${name} ${pickFrom(rng, ['Street', 'Avenue', 'Road', 'Lane', 'Drive', 'Boulevard', 'Court', 'Way', 'Place'])}`,
    cities: [
      ['New York', '100'], ['Los Angeles', '900'], ['Chicago', '606'], ['Houston', '770'],
      ['Phoenix', '850'], ['Philadelphia', '191'], ['San Antonio', '782'], ['San Diego', '921'],
      ['Dallas', '752'], ['Austin', '787'], ['Jacksonville', '322'], ['San Jose', '951'],
      ['Columbus', '432'], ['Charlotte', '282'], ['Indianapolis', '462'], ['Seattle', '981'],
      ['Denver', '802'], ['Boston', '021'], ['Nashville', '372'], ['Portland', '972'],
      ['Las Vegas', '891'], ['Atlanta', '303'], ['Miami', '331'], ['Minneapolis', '554'],
      ['Kansas City', '641'], ['Omaha', '681'], ['Raleigh', '276'], ['Salt Lake City', '841'],
    ],
    postalDigits: 2,
    companies: [
      '{L} LLC', '{L} Inc.', '{L} & Sons', '{L} Group', '{L} & {L2}', '{L} Holdings',
      '{L} Consulting', '{L} Industries', '{L}, {L2} and Partners', '{L} Logistics',
    ],
  },
}

const AREA_CODES = [
  '202', '206', '212', '213', '214', '303', '305', '312', '404', '415', '503', '512', '602', '615',
  '617', '702', '713', '718', '773', '818',
]

const EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net']

/** RFC 5737 documentation blocks. */
const IP_BLOCKS = ['192.0.2', '198.51.100', '203.0.113']

const COUNTRY_CODES = [
  'ES', 'US', 'GB', 'FR', 'DE', 'IT', 'PT', 'MX', 'AR', 'CO', 'CL', 'PE', 'BR', 'CA', 'AU', 'NZ',
  'IE', 'NL', 'BE', 'CH', 'AT', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'GR', 'TR', 'JP', 'KR', 'CN',
  'IN', 'ZA', 'MA', 'EG', 'NG', 'KE', 'VN', 'TH',
]

const LOREM = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut ' +
  'labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris ' +
  'nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse ' +
  'cillum eu fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui ' +
  'officia deserunt mollit anim id est laborum'
).split(' ')

const countryNames = new Map<MockyRegion, string[]>()

/** Country names in the region's language, via Intl so no list ships per language. */
const countriesFor = (region: MockyRegion): string[] => {
  let names = countryNames.get(region)
  if (!names) {
    try {
      const dn = new Intl.DisplayNames([region], { type: 'region' })
      names = COUNTRY_CODES.map((c) => dn.of(c) ?? c)
    } catch {
      names = COUNTRY_CODES
    }
    countryNames.set(region, names)
  }
  return names
}

/** Lowercase ASCII for emails and usernames: "Álvaro Núñez" → "alvaro", "nunez". */
const asciiSlug = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

const finite = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Days since the epoch for a YYYY-MM-DD string, or null if it isn't a real date. */
const dayNumber = (s: string): number | null => {
  const m = DATE_RE.exec(s)
  if (!m) return null
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3])
  const d = new Date(ms)
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    return null
  }
  return ms / 86400000
}

const isoDate = (d: Date): string =>
  `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`

const listValues = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

interface RowContext {
  first: string
  last: string[]
  city: [string, string]
}

/** Per-column values parsed once rather than on every row. */
interface Prepared {
  list: string[]
  /** Inclusive day range for dates. */
  lo: number
  hi: number
}

const prepare = (col: MockyColumn): Prepared => {
  const a = dayNumber(col.from) ?? 0
  const b = dayNumber(col.to) ?? 0
  return {
    list: col.type === 'list' ? listValues(col.list) : [],
    lo: Math.min(a, b),
    hi: Math.max(a, b),
  }
}

/** Column names as they will appear in the output: defaults for blanks, suffixes for repeats. */
const outputNames = (columns: MockyColumn[]): string[] => {
  const seen = new Map<string, number>()
  return columns.map((c) => {
    const base = c.name.trim() || DEFAULT_NAMES[c.type]
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}_${n}`
  })
}

const makeValue = (
  col: MockyColumn,
  prep: Prepared,
  rng: () => number,
  row: number,
  ctx: RowContext,
  region: MockyRegion,
): MockyValue => {
  const data = REGIONS[region]
  switch (col.type) {
    case 'rowNumber':
      return Math.trunc(finite(col.min, 1)) + row
    case 'firstName':
      return ctx.first
    case 'lastName':
      return ctx.last.join(' ')
    case 'fullName':
      return `${ctx.first} ${ctx.last.join(' ')}`
    case 'email': {
      const f = asciiSlug(ctx.first)
      const l = asciiSlug(ctx.last[0])
      const local = pickFrom(rng, [`${f}.${l}`, `${f[0]}.${l}`, `${f}${l}`, `${f}_${l}`, `${l}.${f}`])
      const suffix = rng() < 0.3 ? String(intIn(rng, 1, 99)) : ''
      return `${local}${suffix}@${pickFrom(rng, EMAIL_DOMAINS)}`
    }
    case 'username': {
      const f = asciiSlug(ctx.first)
      const l = asciiSlug(ctx.last[0])
      const base = pickFrom(rng, [`${f}${l}`, `${f}.${l}`, `${f}_${l}`, `${f[0]}${l}`, `${f}${l[0]}`])
      return rng() < 0.5 ? base + intIn(rng, 1, 99) : base
    }
    case 'phone':
      return `+1 ${pickFrom(rng, AREA_CODES)}-555-01${pad(intIn(rng, 0, 99), 2)}`
    case 'street':
      return data.street(rng, pickFrom(rng, data.streets))
    case 'city':
      return ctx.city[0]
    case 'postalCode': {
      const digits = data.postalDigits
      return ctx.city[1] + pad(intIn(rng, 1, 10 ** digits - 1), digits)
    }
    case 'country':
      return pickFrom(rng, countriesFor(region))
    case 'company': {
      const l = pickFrom(rng, data.last)
      let l2 = pickFrom(rng, data.last)
      if (l2 === l) l2 = data.last[(data.last.indexOf(l) + 1) % data.last.length]
      return pickFrom(rng, data.companies).replace('{L}', l).replace('{L2}', l2)
    }
    case 'integer': {
      const a = Math.ceil(Math.min(finite(col.min, 0), finite(col.max, 0)))
      const b = Math.floor(Math.max(finite(col.min, 0), finite(col.max, 0)))
      return b < a ? a : intIn(rng, a, b)
    }
    case 'decimal': {
      // Draw an integer number of steps so the value is on the decimal
      // grid and never rounds past either bound.
      const decimals = Math.max(0, Math.min(10, Math.trunc(finite(col.decimals, 2))))
      const f = 10 ** decimals
      const lo = Math.min(finite(col.min, 0), finite(col.max, 0))
      const hi = Math.max(finite(col.min, 0), finite(col.max, 0))
      const a = Math.ceil(lo * f - 1e-9)
      const b = Math.floor(hi * f + 1e-9)
      return (b < a ? Math.round(lo * f) : intIn(rng, a, b)) / f
    }
    case 'boolean':
      return rng() < 0.5
    case 'date':
    case 'datetime': {
      const { lo, hi } = prep
      if (col.type === 'date') return isoDate(new Date(intIn(rng, lo, hi) * 86400000))
      const d = new Date((lo * 86400 + intIn(rng, 0, (hi - lo + 1) * 86400 - 1)) * 1000)
      return `${isoDate(d)} ${pad(d.getUTCHours(), 2)}:${pad(d.getUTCMinutes(), 2)}:${pad(d.getUTCSeconds(), 2)}`
    }
    case 'uuid': {
      const bytes = Array.from({ length: 16 }, () => Math.floor(rng() * 256))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
    case 'hexColor':
      return '#' + Math.floor(rng() * 0x1000000).toString(16).padStart(6, '0')
    case 'ipv4':
      return `${pickFrom(rng, IP_BLOCKS)}.${intIn(rng, 1, 254)}`
    case 'sentence': {
      const words = Array.from({ length: intIn(rng, 5, 12) }, () => pickFrom(rng, LOREM))
      const text = words.join(' ')
      return text[0].toUpperCase() + text.slice(1) + '.'
    }
    case 'list':
      return pickFrom(rng, prep.list)
  }
}

/** Quote a CSV cell when it holds the delimiter, a quote, a line break or edge spaces. */
const csvCell = (v: MockyValue, delimiter: string): string => {
  if (v === null) return ''
  const s = String(v)
  if (s.includes(delimiter) || /["\r\n]/.test(s) || s !== s.trim()) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

const SQL_BATCH = 100

export const useMocky = () => {
  const defaultName = (type: MockyFieldType): string => DEFAULT_NAMES[type]

  /** Default options for a new column of `type`, merged over neutral values. */
  const columnDefaults = (type: MockyFieldType): Omit<MockyColumn, 'id'> => ({
    name: DEFAULT_NAMES[type],
    type,
    min: 1,
    max: 100,
    decimals: 2,
    from: '2000-01-01',
    to: '2025-12-31',
    list: '',
    blank: 0,
    ...TYPE_DEFAULTS[type],
  })

  /** First problem that would stop generation, or null. */
  const validate = (columns: MockyColumn[]): MockyError | null => {
    if (columns.length === 0) return { code: 'noColumns' }
    const names = outputNames(columns)
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i]
      if (c.type === 'list' && listValues(c.list).length === 0) {
        return { code: 'emptyList', column: names[i] }
      }
      if ((c.type === 'date' || c.type === 'datetime') && (dayNumber(c.from) === null || dayNumber(c.to) === null)) {
        return { code: 'badDates', column: names[i] }
      }
    }
    return null
  }

  /**
   * The first `count` rows for these columns and seed. Assumes
   * {@link validate} passed. `count` is clamped to 0…MOCKY_MAX_ROWS.
   */
  const generate = (
    columns: MockyColumn[],
    count: number,
    seed: string,
    region: MockyRegion,
  ): MockyTable => {
    const n = Math.max(0, Math.min(MOCKY_MAX_ROWS, Math.trunc(finite(count, 0))))
    const data = REGIONS[region]
    const people = makeRng(`${seed}\u0000rows`, 'mulberry32')
    const streams = columns.map((_, i) => makeRng(`${seed}\u0000${i}`, 'mulberry32'))
    const prepared = columns.map(prepare)
    const rows: MockyValue[][] = []
    for (let r = 0; r < n; r++) {
      // Always the same four draws (the second surname too), so rows stay
      // aligned whatever the columns and region.
      const ctx: RowContext = {
        first: pickFrom(people, data.first),
        last: [pickFrom(people, data.last), pickFrom(people, data.last)].slice(0, data.twoSurnames ? 2 : 1),
        city: pickFrom(people, data.cities),
      }
      rows.push(
        columns.map((col, i) => {
          const rng = streams[i]
          const empty = rng() * 100 < finite(col.blank, 0)
          const value = makeValue(col, prepared[i], rng, r, ctx, region)
          return empty ? null : value
        }),
      )
    }
    return { names: outputNames(columns), rows }
  }

  const toJson = (table: MockyTable): string =>
    JSON.stringify(
      table.rows.map((row) => Object.fromEntries(table.names.map((name, i) => [name, row[i]]))),
      null,
      2,
    )

  const toCsv = (table: MockyTable, delimiter: string): string =>
    [table.names, ...table.rows]
      .map((row) => row.map((v) => csvCell(v, delimiter)).join(delimiter))
      .join('\n')

  /**
   * Multi-row INSERT statements, 100 rows each (SQLite's old compound
   * limit is 500, SQL Server's 1000). A dotted table name is quoted part
   * by part, so `public.users` targets a schema. MySQL also needs
   * backslashes doubled because it treats them as escapes by default;
   * SQL Server gets N'' literals so non-ASCII text survives any collation.
   */
  const toSql = (table: MockyTable, tableName: string, dialect: MockyDialect): string => {
    const ident = (s: string): string => {
      if (dialect === 'mysql') return '`' + s.replace(/`/g, '``') + '`'
      if (dialect === 'sqlserver') return '[' + s.replace(/]/g, ']]') + ']'
      return '"' + s.replace(/"/g, '""') + '"'
    }
    const literal = (v: MockyValue): string => {
      if (v === null) return 'NULL'
      if (typeof v === 'number') return String(v)
      if (typeof v === 'boolean') return dialect === 'sqlserver' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
      const body = (dialect === 'mysql' ? v.replace(/\\/g, '\\\\') : v).replace(/'/g, "''")
      return (dialect === 'sqlserver' ? "N'" : "'") + body + "'"
    }
    const target = (tableName.trim() || 'mock_data')
      .split('.')
      .map((part) => ident(part.trim()))
      .join('.')
    const head = `INSERT INTO ${target} (${table.names.map(ident).join(', ')}) VALUES`
    const statements: string[] = []
    for (let i = 0; i < table.rows.length; i += SQL_BATCH) {
      const values = table.rows
        .slice(i, i + SQL_BATCH)
        .map((row) => `  (${row.map(literal).join(', ')})`)
        .join(',\n')
      statements.push(`${head}\n${values};`)
    }
    return statements.join('\n\n')
  }

  return { defaultName, columnDefaults, validate, generate, toJson, toCsv, toSql }
}
