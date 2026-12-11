/**
 * useCheckpass
 *
 * Composable powering the Checkpass tool: estimates how many guesses an
 * attacker needs to find a password, in the spirit of Dropbox's zxcvbn
 * but native and compact. Everything runs locally: there is no breach
 * lookup and no network request of any kind.
 *
 * Several matchers propose overlapping candidate matches, each with its
 * own guess estimate:
 *
 * - dictionary: ~570 very common passwords plus ~700 common words and
 *   names (English, Spanish and a few from other locales), matched
 *   forwards, reversed and through l33t substitutions (@→a, 0→o, 1→i/l…).
 *   A trie walk explores every substitution path, so variants are never
 *   enumerated. Guesses = rank × capitalisation × substitutions × reversal.
 *   Accents are folded, so "contraseña" matches "contrasena".
 * - keyboard walks on QWERTY, AZERTY and QWERTZ (slanted rows, with
 *   shift) and the numeric keypad, scored by length, turns and shifts.
 * - sequences (abc, 2468, zyx), repeats (aaa, abcabc, scored as the
 *   repeated unit's own estimate × count), dates in common layouts and
 *   recent years.
 *
 * A dynamic programme then picks the decomposition with the fewest
 * total guesses, l! × Π guesses + 10⁴^(l−1), as zxcvbn does: the
 * factorial covers match order, the additive term stops a long chain of
 * cheap matches from looking weaker than it is. Gaps are brute-forced.
 * Unlike zxcvbn, which charges a flat 10 per character, a brute-forced
 * segment costs what a mask attack would try: each character's class
 * size (26 letters, 10 digits, 33 ASCII symbols, 100 for anything else)
 * times the ways its capitals could be placed. A word missing from the
 * compact dictionary therefore counts as random letters, which the UI
 * points out.
 *
 * Guess counts are kept as log10 throughout so long passwords never
 * overflow, and input is capped at 128 characters: past that the
 * estimate is astronomical anyway and the quadratic matchers would only
 * slow typing down.
 */

export type CheckpassScore = 0 | 1 | 2 | 3 | 4

export type CheckpassPattern =
  | 'dictionary'
  | 'spatial'
  | 'sequence'
  | 'repeat'
  | 'date'
  | 'year'
  | 'bruteforce'

export type CheckpassScenario = 'onlineThrottled' | 'onlineFast' | 'offlineSlow' | 'offlineFast'

export type CheckpassIssue =
  | 'veryCommon'
  | 'common'
  | 'word'
  | 'reversed'
  | 'l33t'
  | 'capsFirst'
  | 'capsAll'
  | 'spatial'
  | 'sequence'
  | 'repeat'
  | 'date'
  | 'year'
  | 'short'

export type CheckpassSuggestion =
  | 'passphrase'
  | 'avoidWords'
  | 'avoidPatterns'
  | 'avoidDates'
  | 'unpredictable'
  | 'longer'
  | 'unique'

export type CheckpassTimeUnit =
  | 'instant'
  | 'second'
  | 'minute'
  | 'hour'
  | 'day'
  | 'month'
  | 'year'
  | 'centuries'

export interface CheckpassMatch {
  pattern: CheckpassPattern
  /** First and last UTF-16 index of the token, inclusive. */
  i: number
  j: number
  token: string
  /** log10 of the guesses this match alone needs. */
  log10: number
  dictionary?: 'passwords' | 'words'
  word?: string
  rank?: number
  reversed?: boolean
  l33t?: boolean
  caps?: 'none' | 'first' | 'last' | 'all' | 'mixed'
  layout?: string
  turns?: number
  shifted?: number
  ascending?: boolean
  base?: string
  count?: number
  year?: number
}

export interface CheckpassIssueItem {
  code: CheckpassIssue
  token?: string
}

export interface CheckpassResult {
  /** Length in code points of the analysed text. */
  length: number
  /** True when the input was longer than the analysis cap. */
  truncated: boolean
  guessesLog10: number
  score: CheckpassScore
  sequence: CheckpassMatch[]
  crackTimes: { scenario: CheckpassScenario; secondsLog10: number }[]
  issues: CheckpassIssueItem[]
  suggestions: CheckpassSuggestion[]
  classes: { lower: boolean; upper: boolean; digit: boolean; symbol: boolean; other: boolean }
}

export const CHECKPASS_MAX_LENGTH = 128

/** Guesses per second, as log10, for each attacker scenario. */
export const CHECKPASS_SCENARIOS: { id: CheckpassScenario; rateLog10: number }[] = [
  { id: 'onlineThrottled', rateLog10: Math.log10(100 / 3600) },
  { id: 'onlineFast', rateLog10: 1 },
  { id: 'offlineSlow', rateLog10: 4 },
  { id: 'offlineFast', rateLog10: 10 },
]

/**
 * Most common passwords, most frequent first (rank = position). Drawn
 * from public breach-frequency lists, with a few dozen Spanish, French,
 * German, Italian and Portuguese favourites mixed in. Lowercase and
 * unaccented: matching lowercases and folds accents first.
 */
const PASSWORDS = `
123456 password 123456789 12345678 12345 qwerty 1234567 111111 1234567890 123123
abc123 1234 password1 iloveyou 1q2w3e4r 000000 qwerty123 zaq12wsx dragon sunshine
princess letmein 654321 monkey 1qaz2wsx 123321 qwertyuiop superman asdfghjkl 666666
football baseball welcome admin 121212 shadow master 123qwe 7777777 trustno1
michael ashley 987654321 qwe123 aa123456 1q2w3e 123abc mustang access 696969
jordan 555555 hello charlie donald 888888 112233 jennifer zxcvbnm asdfgh hunter
buster soccer harley batman andrew tigger 2000 robert thomas hockey ranger daniel
starwars 11111111 131313 freedom 777777 pass maggie 159753 aaaaaa ginger joshua
cheese amanda summer love nicole chelsea matthew yankees 987654 dallas austin
thunder taylor matrix william corvette martin heather secret merlin diamond
1234qwer hammer silver 222222 88888888 anthony justin test bailey q1w2e3r4t5
patrick internet scooter orange 11111 golfer cookie richard samantha bigdog
guitar jackson whatever mickey chicken sparky snoopy maverick phoenix camaro
peanut morgan falcon cowboy ferrari samsung andrea smokey steelers joseph
mercedes dakota arsenal eagles melissa boomer booboo spider nascar monster tigers
yellow xxxxxx 123123123 gateway marina diablo bulldog qwer1234 compaq purple
banana junior hannah 123654 porsche lakers iceman money cowboys london tennis
999999 coffee scooby 0000 miller boston q1w2e3r4 brandon yamaha chester mother
forever johnny edward 333333 oliver redsox player nikita knight fender barney
midnight please brandy chicago badboy slayer rangers charles angel flower
bigdaddy rabbit wizard jasper enter rachel chris steven winner adidas victoria
natasha jasmine winter prince marine fishing cocacola casper james 232323
raiders marlboro gandalf asdfasdf crystal 87654321 12344321 golf heaven toyota
hello123 freddy password123 passw0rd p4ssw0rd admin123 root toor administrator
guest user login changeme default test123 test1 temp letmein1 welcome1
welcome123 qwerty1 qwerty12 qwertyu asdf asdf1234 zxcv zxcvb 1qazxsw2 qazwsx
qazwsxedc qweasd qweasdzxc 1q2w3e4r5t 1q2w3e4r5t6y q1w2e3 a1b2c3 abcd1234
abcdef abcdefg abcdefgh abc1234 aaaa 1111 111111111 1111111111 2222 3333 4444
5555 6666 7777 8888 9999 12121212 11223344 123698745 147258369 147258 159357
147852369 741852963 963852741 789456123 789456 456789 456123 321321 123456a
a123456 123456q qwerty1234 1234abcd 12qwaszx 1qa2ws3ed 0123456789 0987654321
9876543210 102030 101010 010101 123qweasd 123qweasdzxc 1password password12
password2 pass123 pass1234 mypassword mypass secret1 private iloveyou1 iloveu
loveyou lovely loveme ilovegod babygirl baby babe sweet sweetie honey angels
hello1 nothing something anything computer google facebook youtube instagram
whatsapp iphone apple nokia windows linux ubuntu pokemon naruto minecraft
fortnite roblox harrypotter liverpool manutd juventus barcelona realmadrid
pussycat kitten kitty puppy doggy bubbles butterfly sunflower rainbow unicorn
blessed jesus jesus1 christ godisgood faith church angel1 lucky lucky7 magic
dolphin dolphins tiger lion eagle wolf bear horse panther jaguar cobra viper
killer hunter1 ninja samurai pirate warrior legend hero zeus thor odin loki
matrix1 neo trinity morpheus skywalker vader yoda chewbacca hobbit frodo
sherlock batman1 spiderman ironman hulk superman1 wolverine captain america
soccer1 football2 baseball1 basketball volleyball rugby cricket boxing racing
chelsea1 arsenal1 liverpool1 barca messi ronaldo cr7 neymar beckham zidane
michael1 jordan23 kobe24 lebron23 nirvana metallica beatles eminem rockstar
madonna shakira beyonce music guitar1 piano drummer singer dancer
qwertz qwertzuiop azerty azertyuiop azerty123 qwertz123 ytrewq poiuytrewq
mnbvcxz lkjhgfdsa asdfjkl qwerasdf zxcvasdf 1qaz 2wsx 3edc qazxsw wsxedc
contrasena tequiero teamo teamomucho princesa hola hola123 amor amorcito
mariposa estrella angelito corazon bonita chocolate gatito familia dios
cristo mexico argentina colombia espana madrid sevilla valencia futbol
bocajuniors riverplate tqm carino sebastian alejandra valentina guadalupe
chiquita pollito conejo perrito tesoro mamita papito mama papa abuela amigos
amiga contrasena1 clave clave123 usuario soleil doudou chouchou loulou
marseille bonjour motdepasse chouchoute jetaime hallo passwort schatz hallo123
fussball schalke04 bayern dortmund schatzi ciao juventus1 amore napoli
forzainter senha flamengo corinthians saudade benfica porto sporting
`

/**
 * Common words and first names people build passwords from, most
 * frequent first. Separate from {@link PASSWORDS} so feedback can tell
 * "a known password" from "a dictionary word".
 */
const WORDS = `
love baby angel star sun moon blue red black green white pink gold silver happy
lucky magic music dance money power super sweet cool hot fire ice water dream
heart life god king queen boss lady girl boy man woman friend family home house
mother father sister brother son daughter wife husband kids child forever always
never hello welcome secret pass word admin user login guest test demo
summer winter spring autumn fall rain snow storm wind sky ocean sea beach island
river lake mountain forest tree flower rose lily daisy apple cherry orange lemon
banana mango peach berry melon grape coconut chocolate candy sugar honey cookie
cake pizza pasta burger coffee tea beer wine vodka whisky party night day today
tomorrow morning evening january february march april may june july august
september october november december monday tuesday wednesday thursday friday
saturday sunday one two three four five six seven eight nine ten hundred
thousand million first last best number lucky cat dog puppy kitty bunny horse
pony cow pig sheep goat chicken duck bird eagle hawk falcon owl parrot fish
shark whale dolphin turtle frog snake dragon tiger lion leopard panther wolf fox
bear panda monkey zebra giraffe elephant mouse rat rabbit hamster spider
butterfly bee football soccer baseball basketball hockey tennis golf rugby
boxing racing hunting fishing surfing skate gamer games player winner champion
master killer hunter ninja warrior soldier knight prince princess angel devil
ghost shadow dark light thunder lightning flash speed rocket star planet earth
space galaxy universe alpha omega delta gamma sigma zero hero legend
crazy funny pretty beautiful sexy cute smart happy sad lonely free freedom
peace hope faith grace glory jesus christ lord heaven church bible spirit holy
computer laptop phone mobile internet online google apple windows linux
system server network data cloud cyber hacker matrix code program
school college student teacher doctor nurse police army navy pilot driver
car truck bike motor ford honda toyota bmw audi mercedes porsche ferrari
london paris berlin rome madrid tokyo moscow chicago boston dallas texas
california florida america canada mexico brazil spain france germany italy
england china japan india russia africa europe
michael james john robert david william richard joseph thomas charles daniel
matthew anthony mark paul steven andrew joshua kevin brian george edward
ryan jason justin brandon eric jacob nicholas tyler alexander adam benjamin
samuel jack harry oliver charlie max lucas leo noah ethan liam
mary patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy
lisa betty helen sandra ashley kimberly emily donna michelle amanda melissa
stephanie rebecca laura sharon cynthia amy anna nicole emma olivia sophia
isabella mia charlotte amelia chloe lucy grace sophie hannah lily ella
maria jose juan carlos javier antonio manuel francisco miguel pedro alejandro
fernando pablo sergio jorge luis alberto raul diego alvaro adrian hugo mario
rafael angel ramon enrique andres ricardo roberto eduardo victor oscar ivan
ruben marcos martin gonzalo rodrigo
carmen ana laura isabel lucia marta paula sara elena cristina rosa patricia
andrea alba julia irene raquel silvia beatriz pilar teresa nuria monica
natalia claudia sofia daniela valeria camila victoria alicia marina rocio
garcia rodriguez gonzalez fernandez lopez martinez sanchez perez gomez
jimenez ruiz hernandez diaz moreno munoz alvarez romero alonso gutierrez
navarro torres dominguez vazquez ramos smith johnson williams brown jones
miller davis wilson anderson taylor moore jackson white harris clark
amor vida corazon cielo sol luna estrella flor rosa casa familia madre padre
hermano hermana hijo hija amigo amiga novio novia esposa esposo bebe nene
nena gato perro conejo caballo leon tigre lobo oso pajaro mariposa princesa
principe reina rey angel diablo dios jesus cristo virgen fuego agua tierra
aire verano invierno primavera otono enero febrero marzo abril mayo junio
julio agosto septiembre octubre noviembre diciembre lunes martes miercoles
jueves viernes sabado domingo uno dos tres cuatro cinco seis siete ocho nueve
diez feliz bonita bonito guapa guapo loco loca suerte secreto clave futbol
musica chocolate dulce azul rojo verde negro blanco amarillo morado mundo hola
gracias adios bueno buena grande nuevo nueva mejor siempre nunca todo nada
mucho poco pais ciudad pueblo playa mar rio luz noche tarde manana dinero
trabajo escuela juego jugar ganar campeon fuerza poder libre libertad paz
cancion baile fiesta comida vino cerveza pizza tequila mexico colombia peru
chile cuba venezuela argentina bolivia ecuador uruguay paraguay espana
`

const parseList = (text: string): string[] => text.split(/\s+/).filter((w) => w.length > 0)

interface TrieNode {
  next: Map<string, TrieNode>
  dict?: 'passwords' | 'words'
  rank?: number
}

let trie: TrieNode | null = null

/** Built on first use; passwords go in first so they win over the same word. */
const getTrie = (): TrieNode => {
  if (trie) return trie
  const root: TrieNode = { next: new Map() }
  const add = (word: string, dict: 'passwords' | 'words', rank: number) => {
    let node = root
    for (const ch of word) {
      let child = node.next.get(ch)
      if (!child) {
        child = { next: new Map() }
        node.next.set(ch, child)
      }
      node = child
    }
    if (node.dict === undefined) {
      node.dict = dict
      node.rank = rank
    }
  }
  parseList(PASSWORDS).forEach((w, i) => add(w, 'passwords', i + 1))
  parseList(WORDS).forEach((w, i) => add(w, 'words', i + 1))
  trie = root
  return root
}

/** Letters each look-alike character may stand for. */
const L33T: Record<string, string> = {
  '4': 'a', '@': 'a', '8': 'b', '(': 'c', '{': 'c', '[': 'c', '<': 'c', '3': 'e',
  '6': 'g', '9': 'g', '1': 'il', '!': 'i', '|': 'il', '7': 'lt', '0': 'o',
  '$': 's', '5': 's', '+': 't', '%': 'x', '2': 'z',
}

const nCk = (n: number, k: number): number => {
  if (k > n) return 0
  if (k === 0) return 1
  let r = 1
  for (let d = 1; d <= k; d++) {
    r *= n
    r /= d
    n--
  }
  return r
}

const UPPER_RE = /\p{Lu}/u
const LOWER_RE = /\p{Ll}/u

const capsStyle = (token: string): NonNullable<CheckpassMatch['caps']> => {
  const chars = [...token]
  const upper = chars.filter((c) => UPPER_RE.test(c)).length
  if (upper === 0) return 'none'
  const lower = chars.filter((c) => LOWER_RE.test(c)).length
  if (lower === 0) return 'all'
  if (upper === 1 && UPPER_RE.test(chars[0])) return 'first'
  if (upper === 1 && UPPER_RE.test(chars[chars.length - 1])) return 'last'
  return 'mixed'
}

/** Ways to place `upper` capitals among `upper + lower` letters, at least one of each. */
const mixedCaps = (upper: number, lower: number): number => {
  let v = 0
  for (let i = 1; i <= Math.min(upper, lower); i++) v += nCk(upper + lower, i)
  return v
}

/** zxcvbn's uppercase variations: the ways the token's capitals could be placed. */
const capsVariations = (token: string, style: NonNullable<CheckpassMatch['caps']>): number => {
  if (style === 'none') return 1
  if (style !== 'mixed') return 2
  const chars = [...token]
  return mixedCaps(
    chars.filter((c) => UPPER_RE.test(c)).length,
    chars.filter((c) => LOWER_RE.test(c)).length,
  )
}

/** zxcvbn's l33t variations, given the (symbol → letter) pairs used. */
const l33tVariations = (token: string, subs: [string, string][]): number => {
  const lower = token.toLowerCase()
  let v = 1
  for (const [sym, letter] of subs) {
    let s = 0
    let u = 0
    for (const c of lower) {
      if (c === sym) s++
      else if (c === letter) u++
    }
    if (s === 0 || u === 0) {
      v *= 2
    } else {
      let p = 0
      for (let i = 1; i <= Math.min(s, u); i++) p += nCk(s + u, i)
      v *= p
    }
  }
  return v
}

/** Lowercase and strip the accent from one UTF-16 unit, keeping indices aligned. */
const foldChar = (ch: string): string => ch.toLowerCase().normalize('NFD').charAt(0)

const dictionaryMatches = (password: string): CheckpassMatch[] => {
  const root = getTrie()
  const out: CheckpassMatch[] = []
  const n = password.length

  const scan = (text: string, reversed: boolean) => {
    const folded = text.split('').map(foldChar)
    for (let i = 0; i < n; i++) {
      const walk = (node: TrieNode, j: number, word: string, subs: [string, string][]) => {
        if (node.dict && j - i >= 3) {
          const ti = reversed ? n - j : i
          const tj = reversed ? n - 1 - i : j - 1
          const token = password.slice(ti, tj + 1)
          const caps = capsStyle(token)
          const uniqueSubs = subs.filter(
            (s, k) => subs.findIndex((o) => o[0] === s[0] && o[1] === s[1]) === k,
          )
          const guesses =
            node.rank! *
            capsVariations(token, caps) *
            (uniqueSubs.length ? l33tVariations(token, uniqueSubs) : 1) *
            (reversed ? 2 : 1)
          out.push({
            pattern: 'dictionary',
            i: ti,
            j: tj,
            token,
            log10: Math.log10(guesses),
            dictionary: node.dict,
            word,
            rank: node.rank,
            reversed,
            l33t: uniqueSubs.length > 0,
            caps,
          })
        }
        if (j >= n) return
        const ch = folded[j]
        const plain = node.next.get(ch)
        if (plain) walk(plain, j + 1, word + ch, subs)
        const alts = L33T[text[j]]
        if (!alts) return
        for (const letter of alts) {
          const child = node.next.get(letter)
          if (child) walk(child, j + 1, word + letter, [...subs, [text[j], letter]])
        }
      }
      walk(root, i, '', [])
    }
  }

  scan(password, false)
  const forward = new Set(out.map((m) => `${m.i}:${m.j}`))
  scan(password.split('').reverse().join(''), true)
  // "god" read backwards is not news when "dog" is a word too.
  return out.filter((m) => !m.reversed || !forward.has(`${m.i}:${m.j}`))
}

interface KeyGraph {
  name: string
  /** Character → key index, and whether it needs shift. */
  keys: Map<string, { key: number; shifted: boolean }>
  /** Neighbour key index per direction, -1 when there is none. */
  adjacent: number[][]
  starts: number
  degree: number
}

/**
 * Build a keyboard graph from rows of [unshifted, shifted, x offset].
 * Slanted keyboards have six neighbours per key (each row sits half a
 * key to the right of the one above); the keypad is a straight grid
 * with eight. A space leaves a gap in a row, or marks a key with no
 * shifted character worth matching.
 */
const buildGraph = (name: string, rows: [string, string, number][], slanted: boolean): KeyGraph => {
  const keys = new Map<string, { key: number; shifted: boolean }>()
  const positions = new Map<string, number>()
  const coords: [number, number][] = []
  rows.forEach(([plain, shifted, offset], y) => {
    ;[...plain].forEach((ch, col) => {
      if (ch === ' ') return
      const x = offset + col
      const k = coords.length
      coords.push([x, y])
      positions.set(`${y}:${x * 2}`, k)
      if (!keys.has(ch)) keys.set(ch, { key: k, shifted: false })
      const s = [...shifted][col]
      if (s && s !== ' ' && !keys.has(s)) keys.set(s, { key: k, shifted: true })
    })
  })
  const dirs: [number, number][] = slanted
    ? [[-1, 0], [-0.5, -1], [0.5, -1], [1, 0], [0.5, 1], [-0.5, 1]]
    : [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]]
  const adjacent = coords.map(([x, y]) =>
    dirs.map(([dx, dy]) => positions.get(`${y + dy}:${(x + dx) * 2}`) ?? -1),
  )
  const degree =
    adjacent.reduce((sum, list) => sum + list.filter((k) => k >= 0).length, 0) / adjacent.length
  return { name, keys, adjacent, starts: keys.size, degree }
}

let graphs: KeyGraph[] | null = null

const getGraphs = (): KeyGraph[] => {
  if (graphs) return graphs
  graphs = [
    buildGraph('qwerty', [
      ['`1234567890-=', '~!@#$%^&*()_+', 0],
      ['qwertyuiop[]\\', 'QWERTYUIOP{}|', 1.5],
      ["asdfghjkl;'", 'ASDFGHJKL:"', 2],
      ['zxcvbnm,./', 'ZXCVBNM<>?', 2.5],
    ], true),
    buildGraph('azerty', [
      ['²&é"\'(-è_çà)=', ' 1234567890°+', 0],
      ['azertyuiop^$', 'AZERTYUIOP¨£', 1.5],
      ['qsdfghjklmù*', 'QSDFGHJKLM%µ', 2],
      ['<wxcvbn,;:!', '>WXCVBN?./§', 1.5],
    ], true),
    buildGraph('qwertz', [
      ['^1234567890ß´', '°!"§$%&/()=?`', 0],
      ['qwertzuiopü+', 'QWERTZUIOPÜ*', 1.5],
      ['asdfghjklöä#', "ASDFGHJKLÖÄ'", 2],
      ['<yxcvbnm,.-', '>YXCVBNM;:_', 1.5],
    ], true),
    buildGraph('keypad', [
      ['/*-', '', 1],
      ['789+', '', 0],
      ['456', '', 0],
      ['123', '', 0],
      ['0 .', '', 0],
    ], false),
  ]
  return graphs
}

const spatialGuessesLog10 = (g: KeyGraph, length: number, turns: number, shifted: number): number => {
  let guesses = 0
  for (let i = 2; i <= length; i++) {
    for (let j = 1; j <= Math.min(turns, i - 1); j++) {
      guesses += nCk(i - 1, j - 1) * g.starts * g.degree ** j
    }
  }
  let log = Math.log10(guesses)
  const unshifted = length - shifted
  if (shifted > 0) {
    if (unshifted === 0) {
      log += Math.log10(2)
    } else {
      let v = 0
      for (let i = 1; i <= Math.min(shifted, unshifted); i++) v += nCk(length, i)
      log += Math.log10(v)
    }
  }
  return log
}

const spatialMatches = (password: string): CheckpassMatch[] => {
  const out: CheckpassMatch[] = []
  for (const g of getGraphs()) {
    let i = 0
    while (i < password.length - 1) {
      let j = i + 1
      let lastDir = -1
      let turns = 0
      let shifted = g.keys.get(password[i])?.shifted ? 1 : 0
      while (true) {
        const prev = g.keys.get(password[j - 1])
        const cur = j < password.length ? g.keys.get(password[j]) : undefined
        const dir = prev && cur ? g.adjacent[prev.key].indexOf(cur.key) : -1
        if (dir >= 0) {
          if (cur!.shifted) shifted++
          if (dir !== lastDir) {
            turns++
            lastDir = dir
          }
          j++
          continue
        }
        if (j - i > 2) {
          out.push({
            pattern: 'spatial',
            i,
            j: j - 1,
            token: password.slice(i, j),
            log10: spatialGuessesLog10(g, j - i, turns, shifted),
            layout: g.name,
            turns,
            shifted,
          })
        }
        i = j
        break
      }
    }
  }
  return out
}

const charClass = (c: string): number => {
  if (c >= 'a' && c <= 'z') return 1
  if (c >= 'A' && c <= 'Z') return 2
  if (c >= '0' && c <= '9') return 3
  return 0
}

/** Runs of 3+ letters or digits of one class with a constant step of 1 to 5. */
const sequenceMatches = (password: string): CheckpassMatch[] => {
  const out: CheckpassMatch[] = []
  const n = password.length
  let i = 0
  while (i < n - 2) {
    const cls = charClass(password[i])
    const delta = password.charCodeAt(i + 1) - password.charCodeAt(i)
    if (cls === 0 || charClass(password[i + 1]) !== cls || delta === 0 || Math.abs(delta) > 5) {
      i++
      continue
    }
    let j = i + 1
    while (
      j + 1 < n &&
      charClass(password[j + 1]) === cls &&
      password.charCodeAt(j + 1) - password.charCodeAt(j) === delta
    ) {
      j++
    }
    if (j - i >= 2) {
      const token = password.slice(i, j + 1)
      const first = token[0]
      let base = 'aAzZ019'.includes(first) ? 4 : cls === 3 ? 10 : 26
      if (delta < 0) base *= 2
      out.push({
        pattern: 'sequence',
        i,
        j,
        token,
        log10: Math.log10(base * token.length),
        ascending: delta > 0,
      })
      // The last character may start the next run (abcfed → abc, cfed…).
      i = j
    } else {
      i++
    }
  }
  return out
}

const repeatMatches = (password: string): CheckpassMatch[] => {
  const out: CheckpassMatch[] = []
  const greedy = /(.+)\1+/gu
  const lazy = /(.+?)\1+/gu
  const lazyAnchored = /^(.+?)\1+$/u
  let last = 0
  while (last < password.length) {
    greedy.lastIndex = last
    lazy.lastIndex = last
    const g = greedy.exec(password)
    const l = lazy.exec(password)
    if (!g || !l) break
    // The greedy match finds "abcabc" in "aabcabc"-like strings the lazy one
    // would cut short; the lazy one finds the smallest repeated unit.
    const useGreedy = g[0].length > l[0].length
    const m = useGreedy ? g : l
    const base = useGreedy ? lazyAnchored.exec(g[0])![1] : l[1]
    const baseLog10 = estimate(base).guessesLog10
    const count = m[0].length / base.length
    out.push({
      pattern: 'repeat',
      i: m.index,
      j: m.index + m[0].length - 1,
      token: m[0],
      log10: baseLog10 + Math.log10(count),
      base,
      count,
    })
    last = m.index + m[0].length
  }
  return out
}

const DATE_MIN_YEAR = 1000
const DATE_MAX_YEAR = 2050
const MIN_YEAR_SPACE = 20

/** Where to cut an all-digit token of each length into three numbers. */
const DATE_SPLITS: Record<number, [number, number][]> = {
  4: [[1, 2], [2, 3]],
  5: [[1, 3], [2, 3]],
  6: [[1, 2], [2, 4], [4, 5]],
  7: [[1, 3], [2, 3], [4, 5], [4, 6]],
  8: [[2, 4], [4, 6]],
}

const toDayMonth = (a: number, b: number): boolean =>
  (a >= 1 && a <= 31 && b >= 1 && b <= 12) || (b >= 1 && b <= 31 && a >= 1 && a <= 12)

/** zxcvbn's map_ints_to_dmy: the year of a plausible date, or null. */
const dateYear = (ints: [number, number, number]): number | null => {
  if (ints[1] > 31 || ints[1] <= 0) return null
  let over12 = 0
  let over31 = 0
  let under1 = 0
  for (const v of ints) {
    if ((v > 99 && v < DATE_MIN_YEAR) || v > DATE_MAX_YEAR) return null
    if (v > 31) over31++
    if (v > 12) over12++
    if (v <= 0) under1++
  }
  if (over31 >= 2 || over12 === 3 || under1 >= 2) return null
  const splits: [number, number, number][] = [
    [ints[2], ints[0], ints[1]],
    [ints[0], ints[1], ints[2]],
  ]
  for (const [y, a, b] of splits) {
    if (y >= DATE_MIN_YEAR && y <= DATE_MAX_YEAR) return toDayMonth(a, b) ? y : null
  }
  for (const [y, a, b] of splits) {
    if (toDayMonth(a, b)) return y > 99 ? y : y > 50 ? y + 1900 : y + 2000
  }
  return null
}

const dateGuessesLog10 = (year: number, refYear: number, separator: boolean): number =>
  Math.log10(Math.max(Math.abs(year - refYear), MIN_YEAR_SPACE) * 365 * (separator ? 4 : 1))

const dateMatches = (password: string, refYear: number): CheckpassMatch[] => {
  const found: CheckpassMatch[] = []
  const n = password.length
  const push = (i: number, j: number, year: number, separator: boolean) =>
    found.push({
      pattern: 'date',
      i,
      j,
      token: password.slice(i, j + 1),
      log10: dateGuessesLog10(year, refYear, separator),
      year,
    })

  for (let i = 0; i + 4 <= n; i++) {
    for (let j = i + 3; j <= i + 7 && j < n; j++) {
      const token = password.slice(i, j + 1)
      if (!/^\d+$/.test(token)) continue
      let best: number | null = null
      for (const [k, l] of DATE_SPLITS[token.length]) {
        const y = dateYear([+token.slice(0, k), +token.slice(k, l), +token.slice(l)])
        if (y !== null && (best === null || Math.abs(y - refYear) < Math.abs(best - refYear))) best = y
      }
      if (best !== null) push(i, j, best, false)
    }
  }
  const withSeparator = /^(\d{1,4})([\s/\\_.-])(\d{1,2})\2(\d{1,4})$/
  for (let i = 0; i + 6 <= n; i++) {
    for (let j = i + 5; j <= i + 9 && j < n; j++) {
      const m = withSeparator.exec(password.slice(i, j + 1))
      if (!m) continue
      const y = dateYear([+m[1], +m[3], +m[4]])
      if (y !== null) push(i, j, y, true)
    }
  }
  // A date inside a longer date adds nothing.
  return found.filter((m) => !found.some((o) => o !== m && o.i <= m.i && o.j >= m.j))
}

const yearMatches = (password: string, refYear: number): CheckpassMatch[] => {
  const out: CheckpassMatch[] = []
  for (const m of password.matchAll(/19\d\d|20\d\d/g)) {
    const year = +m[0]
    out.push({
      pattern: 'year',
      i: m.index!,
      j: m.index! + 3,
      token: m[0],
      log10: Math.log10(Math.max(Math.abs(year - refYear), MIN_YEAR_SPACE)),
      year,
    })
  }
  return out
}

/** Character classes as bits, for the summary shown next to the meter. */
const LOWER = 1
const UPPER = 2
const DIGIT = 4
const SYMBOL = 8
const OTHER = 16

const classBit = (ch: string): number => {
  if (ch >= 'a' && ch <= 'z') return LOWER
  if (ch >= 'A' && ch <= 'Z') return UPPER
  if (ch >= '0' && ch <= '9') return DIGIT
  if (ch >= ' ' && ch <= '~') return SYMBOL
  return OTHER
}

/**
 * log10 of the alphabet a mask attack draws one UTF-16 unit from.
 * Letters count 26 whatever their case (capitals are priced separately,
 * like in dictionary words); the low half of a surrogate pair is free so
 * an emoji counts once.
 */
const unitLog10 = (code: number): number => {
  if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90)) return Math.log10(26)
  if (code >= 48 && code <= 57) return 1
  if (code >= 32 && code <= 126) return Math.log10(33)
  if (code >= 0xdc00 && code <= 0xdfff) return 0
  return 2
}

/** log10(10^a + 10^b) without leaving log space. */
const logAdd = (a: number, b: number): number => {
  const hi = Math.max(a, b)
  const lo = Math.min(a, b)
  return hi + Math.log10(1 + 10 ** (lo - hi))
}

const D_LOG10 = 4
const MIN_SUBMATCH_SINGLE_LOG10 = 1
const MIN_SUBMATCH_MULTI_LOG10 = Math.log10(50)

interface DpState {
  pi: number
  g: number
  m: CheckpassMatch
}

/** zxcvbn's most_guessable_match_sequence, in log10. */
const mostGuessable = (password: string, matches: CheckpassMatch[]) => {
  const n = password.length
  if (n === 0) return { guessesLog10: 0, sequence: [] as CheckpassMatch[] }
  const logFact = [0]
  for (let i = 1; i <= n + 1; i++) logFact[i] = logFact[i - 1] + Math.log10(i)

  const effective = (m: CheckpassMatch): number => {
    if (m.j - m.i + 1 === n) return m.log10
    const min = m.i === m.j ? MIN_SUBMATCH_SINGLE_LOG10 : MIN_SUBMATCH_MULTI_LOG10
    return Math.max(m.log10, min)
  }

  const byEnd: CheckpassMatch[][] = Array.from({ length: n }, () => [])
  for (const m of matches) byEnd[m.j].push(m)
  const states: Map<number, DpState>[] = Array.from({ length: n }, () => new Map())

  const update = (m: CheckpassMatch, l: number) => {
    let pi = effective(m)
    if (l > 1) pi += states[m.i - 1].get(l - 1)!.pi
    const g = logAdd(logFact[l] + pi, (l - 1) * D_LOG10)
    for (const [cl, cs] of states[m.j]) {
      if (cl <= l && cs.g <= g) return
    }
    states[m.j].set(l, { pi, g, m })
  }

  for (let k = 0; k < n; k++) {
    for (const m of byEnd[k]) {
      if (m.i === 0) update(m, 1)
      else for (const l of states[m.i - 1].keys()) update(m, l + 1)
    }
    // Brute force from every start to k, never two brute-force runs in a
    // row. Built leftwards so each step only adds one character's cost
    // and updates the capitals count.
    let charsLog10 = 0
    let upper = 0
    let lower = 0
    let upperAt = -1
    for (let i = k; i >= 0; i--) {
      const ch = password[i]
      charsLog10 += unitLog10(password.charCodeAt(i))
      if (UPPER_RE.test(ch)) {
        upper++
        upperAt = i
      } else if (LOWER_RE.test(ch)) {
        lower++
      }
      let caps = 1
      if (upper > 0) {
        const edge = upper === 1 && (upperAt === i || upperAt === k)
        caps = lower === 0 || edge ? 2 : mixedCaps(upper, lower)
      }
      const bf: CheckpassMatch = {
        pattern: 'bruteforce',
        i,
        j: k,
        token: password.slice(i, k + 1),
        log10: charsLog10 + Math.log10(caps),
      }
      if (i === 0) {
        update(bf, 1)
        continue
      }
      for (const [l, s] of states[i - 1]) {
        if (s.m.pattern !== 'bruteforce') update(bf, l + 1)
      }
    }
  }

  let bestL = 0
  let bestG = Infinity
  for (const [l, s] of states[n - 1]) {
    if (s.g < bestG) {
      bestG = s.g
      bestL = l
    }
  }
  const sequence: CheckpassMatch[] = []
  let k = n - 1
  let l = bestL
  while (k >= 0) {
    const s = states[k].get(l)!
    sequence.unshift({ ...s.m, log10: effective(s.m) })
    k = s.m.i - 1
    l--
  }
  return { guessesLog10: bestG, sequence }
}

/** Guess estimate for one string: every matcher, then the cheapest decomposition. */
const estimate = (password: string) => {
  const refYear = new Date().getFullYear()
  const matches = [
    ...dictionaryMatches(password),
    ...spatialMatches(password),
    ...sequenceMatches(password),
    ...repeatMatches(password),
    ...dateMatches(password, refYear),
    ...yearMatches(password, refYear),
  ]
  return mostGuessable(password, matches)
}

/**
 * zxcvbn's bands are 10^3, 10^6, 10^8 and 10^10 guesses, tuned for its
 * flat 10 guesses per brute-forced character. Brute force here prices
 * characters by their class, so the top two bands are raised: 8 random
 * lowercase letters (10^11) would otherwise be "strong" while a fast
 * hash falls in seconds.
 */
const scoreOf = (log10: number): CheckpassScore => {
  if (log10 < 3) return 0
  if (log10 < 6) return 1
  if (log10 < 9) return 2
  if (log10 < 12) return 3
  return 4
}

const feedback = (sequence: CheckpassMatch[], length: number, score: CheckpassScore) => {
  const issues: CheckpassIssueItem[] = []
  const add = (code: CheckpassIssue, token?: string) => {
    if (!issues.some((x) => x.code === code)) issues.push({ code, token })
  }
  const whole = sequence.length === 1
  for (const m of sequence) {
    if (m.pattern === 'dictionary') {
      if (m.dictionary === 'passwords') add(whole && m.rank! <= 100 ? 'veryCommon' : 'common', m.token)
      else add('word', m.token)
      if (m.reversed) add('reversed', m.token)
      if (m.l33t) add('l33t')
      if (m.caps === 'first') add('capsFirst')
      if (m.caps === 'all') add('capsAll')
    } else if (m.pattern !== 'bruteforce') {
      add(m.pattern, m.token)
    }
  }
  if (length < 12) add('short')

  // A strong password has nothing worth flagging: a passphrase is made of
  // words on purpose.
  if (score === 4) return { issues: [], suggestions: ['unique'] as CheckpassSuggestion[] }

  const has = (...codes: CheckpassIssue[]) => issues.some((x) => codes.includes(x.code))
  const suggestions: CheckpassSuggestion[] = []
  if (score <= 2) suggestions.push('passphrase')
  if (has('veryCommon', 'common', 'word', 'reversed')) suggestions.push('avoidWords')
  if (has('spatial', 'sequence', 'repeat')) suggestions.push('avoidPatterns')
  if (has('date', 'year')) suggestions.push('avoidDates')
  if (has('l33t', 'capsFirst', 'capsAll')) suggestions.push('unpredictable')
  if (score === 3) suggestions.push('longer')
  suggestions.push('unique')
  return { issues, suggestions }
}

export const useCheckpass = () => {
  /**
   * Full analysis of a password. Call it only with a non-empty string;
   * anything past {@link CHECKPASS_MAX_LENGTH} code points is ignored.
   */
  const analyze = (input: string): CheckpassResult => {
    const points = [...input]
    const truncated = points.length > CHECKPASS_MAX_LENGTH
    const password = truncated ? points.slice(0, CHECKPASS_MAX_LENGTH).join('') : input
    const length = Math.min(points.length, CHECKPASS_MAX_LENGTH)
    const { guessesLog10, sequence } = estimate(password)
    const score = scoreOf(guessesLog10)
    let mask = 0
    for (const ch of password) mask |= classBit(ch)
    return {
      length,
      truncated,
      guessesLog10,
      score,
      sequence,
      crackTimes: CHECKPASS_SCENARIOS.map((s) => ({
        scenario: s.id,
        secondsLog10: guessesLog10 - s.rateLog10,
      })),
      ...feedback(sequence, length, score),
      classes: {
        lower: (mask & LOWER) > 0,
        upper: (mask & UPPER) > 0,
        digit: (mask & DIGIT) > 0,
        symbol: (mask & SYMBOL) > 0,
        other: (mask & OTHER) > 0,
      },
    }
  }

  /** Round a duration to its largest whole unit, the way people say it. */
  const timeParts = (secondsLog10: number): { unit: CheckpassTimeUnit; value: number } => {
    if (secondsLog10 < 0) return { unit: 'instant', value: 0 }
    const seconds = 10 ** secondsLog10
    const year = 31556952
    if (seconds >= 100 * year) return { unit: 'centuries', value: 0 }
    const units: [CheckpassTimeUnit, number][] = [
      ['year', year],
      ['month', year / 12],
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ]
    for (const [unit, size] of units) {
      if (seconds >= size) return { unit, value: Math.round(seconds / size) }
    }
    return { unit: 'second', value: Math.round(seconds) }
  }

  return { analyze, timeParts }
}
