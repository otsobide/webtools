/**
 * useXmlJson
 *
 * Composable powering the XmlJson tool: converts XML to JSON and back.
 * XML is parsed by the browser's own DOMParser, so there is no library
 * and nothing is fetched (browsers never load external DTDs or entities
 * here). A parse failure comes back as a `parsererror` element instead
 * of an exception; its text is mined for the line, column and message,
 * which Blink/WebKit and Gecko word differently (Gecko even translates
 * it into the browser's language, so only its numbers are relied on).
 * The error element is told apart from a real `<parsererror>` tag by its
 * namespace, learnt once by parsing a broken string.
 *
 * Mapping, the same in both directions:
 * - The root element is the single top-level key: `<a/>` ↔ `{ "a": "" }`.
 * - Attributes are keys with a prefix (`@id` by default). Namespaces are
 *   kept as written: `<x:a xmlns:x="…">` ↔ `{ "x:a": { "@xmlns:x": "…" } }`.
 * - An element with only text becomes that text; with attributes or
 *   children too, the text goes under `#text`. Empty elements are "".
 * - Repeated sibling elements become an array, or every element does
 *   with `alwaysArray`. Order between different names is therefore not
 *   kept: `<b/><c/><b/>` comes back as `<b/><b/><c/>`.
 * - Text is trimmed and whitespace-only text dropped, which is what lets
 *   pretty-printed XML round-trip. Mixed content keeps its text, joined,
 *   but not its place between the child elements.
 * - CDATA becomes `#cdata` or merges into the text; comments become
 *   `#comment` or are dropped. Processing instructions and the doctype
 *   are always dropped.
 * - Number and boolean coercion only converts text that prints back
 *   identically (`12`, `-3.5`, `true`), so `007`, `1.0` and 20-digit IDs
 *   stay strings and XML → JSON → XML loses nothing.
 *
 * JSON → XML uses the value's only element key as the root, as long as
 * that key's value isn't an array. Anything else (several keys, arrays,
 * plain values) is wrapped in a root element named by the caller, and
 * array entries with no key of their own (top-level or nested arrays)
 * become `item` elements. Keys must be namespace-valid XML names (at
 * most one colon); a bad one is reported with its path. Values are
 * escaped, line breaks and tabs in attributes become character
 * references so parsers don't normalise them to spaces, `--` in comments
 * gets a space, and `]]>` inside CDATA is split across two sections.
 * Control characters XML 1.0 can't represent at all are an error rather
 * than silently dropped.
 *
 * Objects built from XML have no prototype, so an element called
 * `__proto__` is just a key.
 */

export type XmlJsonDetected = 'xml' | 'json' | 'empty' | 'unknown'

export const XMLJSON_ATTR_PREFIXES = ['@', '$', '-', '_']

export interface XmlJsonReadOptions {
  attrPrefix: string
  alwaysArray: boolean
  coerce: boolean
  keepComments: boolean
  keepCdata: boolean
}

export interface XmlJsonWriteOptions {
  attrPrefix: string
  rootName: string
  /** Spaces per level; 0 writes everything on one line. */
  indent: number
  declaration: boolean
}

export type XmlJsonErrorCode = 'invalidXml' | 'invalidJson' | 'badName' | 'badRootName' | 'badChar'

export interface XmlJsonError {
  code: XmlJsonErrorCode
  /** Parser message (invalidXml, invalidJson). */
  msg?: string
  line?: number | null
  col?: number | null
  /** The offending key or root name (badName, badRootName). */
  name?: string
  /** Where in the JSON, e.g. `catalog.book[1].@id` (badName, badChar). */
  path?: string
}

export interface XmlJsonResult {
  output: string
  error: XmlJsonError | null
}

/** The slice of the DOM the converter reads, so tests can feed it plain objects. */
interface XmlNode {
  nodeType: number
  nodeName: string
  nodeValue: string | null
  childNodes: ArrayLike<XmlNode>
  attributes?: ArrayLike<{ name: string; value: string }>
}

type JsonObject = Record<string, unknown>

const ELEMENT_NODE = 1
const TEXT_NODE = 3
const CDATA_NODE = 4
const COMMENT_NODE = 8

const TEXT_KEY = '#text'
const CDATA_KEY = '#cdata'
const COMMENT_KEY = '#comment'

// XML 1.0 NameStartChar / NameChar, without the colon: names may have at
// most one, between two of these (Namespaces in XML's QName).
const NAME_START =
  'A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D' +
  '\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}'
const NAME_CHAR = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040`
const NCNAME = `[${NAME_START}][${NAME_CHAR}]*`
const QNAME_RE = new RegExp(`^(?:${NCNAME}:)?${NCNAME}$`, 'u')

// Characters XML 1.0 can't carry even as a character reference, lone
// surrogates included (no `u` flag, so the pattern sees code units).
const INVALID_CHAR_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const isPlainObject = (v: unknown): v is JsonObject =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const coerceText = (s: string, coerce: boolean): string | number | boolean => {
  if (!coerce) return s
  if (s === 'true') return true
  if (s === 'false') return false
  if (/^-?\d/.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n) && String(n) === s) return n
  }
  return s
}

/** Second occurrence of a key turns it into an array; values from XML are never arrays themselves. */
const addValue = (obj: JsonObject, key: string, value: unknown, asArray: boolean) => {
  if (Object.prototype.hasOwnProperty.call(obj, key)) {
    const prev = obj[key]
    if (Array.isArray(prev)) prev.push(value)
    else obj[key] = [prev, value]
  } else {
    obj[key] = asArray ? [value] : value
  }
}

const convertElement = (el: XmlNode, o: XmlJsonReadOptions): unknown => {
  const attrs: JsonObject = Object.create(null)
  const children: JsonObject = Object.create(null)
  let text = ''
  let cdata: string | null = null

  const list = el.attributes
  if (list) {
    for (let i = 0; i < list.length; i++) {
      attrs[o.attrPrefix + list[i].name] = coerceText(list[i].value, o.coerce)
    }
  }
  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i]
    if (node.nodeType === ELEMENT_NODE) {
      addValue(children, node.nodeName, convertElement(node, o), o.alwaysArray)
    } else if (node.nodeType === TEXT_NODE) {
      text += node.nodeValue ?? ''
    } else if (node.nodeType === CDATA_NODE) {
      if (o.keepCdata) {
        // Placeholder now so the key keeps its place among the children.
        if (cdata === null) children[CDATA_KEY] = ''
        cdata = (cdata ?? '') + (node.nodeValue ?? '')
      } else {
        text += node.nodeValue ?? ''
      }
    } else if (node.nodeType === COMMENT_NODE && o.keepComments) {
      addValue(children, COMMENT_KEY, (node.nodeValue ?? '').trim(), false)
    }
  }
  // Adjacent sections are joined back, which also undoes the `]]>` split.
  if (cdata !== null) children[CDATA_KEY] = cdata
  text = text.trim()

  const attrKeys = Object.keys(attrs)
  const childKeys = Object.keys(children)
  if (attrKeys.length === 0 && childKeys.length === 0) return coerceText(text, o.coerce)

  const out: JsonObject = Object.create(null)
  for (const k of attrKeys) out[k] = attrs[k]
  if (text) out[TEXT_KEY] = coerceText(text, o.coerce)
  for (const k of childKeys) out[k] = children[k]
  return out
}

/** Converts a parsed document (or anything shaped like one) to a JSON value. */
const convertDocument = (doc: XmlNode, o: XmlJsonReadOptions): JsonObject => {
  const out: JsonObject = Object.create(null)
  for (let i = 0; i < doc.childNodes.length; i++) {
    const node = doc.childNodes[i]
    if (node.nodeType === ELEMENT_NODE) {
      out[node.nodeName] = convertElement(node, o)
    } else if (node.nodeType === COMMENT_NODE && o.keepComments) {
      addValue(out, COMMENT_KEY, (node.nodeValue ?? '').trim(), false)
    }
  }
  return out
}

const describeParseError = (el: Element): XmlJsonError => {
  // Blink and WebKit put "error on line 3 at column 7: Opening and ending tag
  // mismatch…" in a child <div>, between two headings that would otherwise
  // run into the message.
  for (const child of Array.from(el.children)) {
    const blink = /line (\d+) at column (\d+):\s*([^\n]*)/.exec(child.textContent ?? '')
    if (blink) {
      return { code: 'invalidXml', line: Number(blink[1]), col: Number(blink[2]), msg: blink[3].trim() }
    }
  }
  // Gecko, localised: "<Title>: <message>\n<Location>: <url>\n<Line Number> 3, <Column> 7:"
  // followed by a <sourcetext> child with the excerpt, which we leave out.
  let own = ''
  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i]
    if (node.nodeType === TEXT_NODE) own += node.nodeValue ?? ''
  }
  const lines = own.trim().split('\n').map((l) => l.trim()).filter(Boolean)
  const pos = lines.length > 1 ? /(\d+)\D+(\d+)\D*$/.exec(lines[lines.length - 1]) : null
  if (pos) {
    const first = lines[0]
    const colon = first.indexOf(':')
    return {
      code: 'invalidXml',
      line: Number(pos[1]),
      col: Number(pos[2]),
      msg: (colon >= 0 ? first.slice(colon + 1) : first).trim(),
    }
  }
  const fallback = lines[0] ?? (el.textContent ?? '').trim().split('\n')[0]
  return { code: 'invalidXml', line: null, col: null, msg: fallback.trim() }
}

let parserErrorNs: string | null | undefined

const parseXml = (text: string): Document => {
  const parser = new DOMParser()
  if (parserErrorNs === undefined) {
    parserErrorNs =
      parser.parseFromString('<', 'application/xml').getElementsByTagName('parsererror')[0]
        ?.namespaceURI ?? null
  }
  const doc = parser.parseFromString(text, 'application/xml')
  const err = doc.getElementsByTagNameNS(parserErrorNs, 'parsererror')[0]
  if (err) throw describeParseError(err)
  return doc
}

const jsonParseError = (err: unknown, text: string): XmlJsonError => {
  const msg = (err as Error).message
  // V8 and Gecko both say "line L column C" nowadays; older V8 only gives "position N".
  const lc = /line (\d+) column (\d+)/.exec(msg)
  if (lc) return { code: 'invalidJson', msg, line: Number(lc[1]), col: Number(lc[2]) }
  const posMatch = /position (\d+)/.exec(msg)
  if (posMatch) {
    const pos = Number(posMatch[1])
    let line = 1
    let col = 1
    for (let i = 0; i < pos && i < text.length; i++) {
      if (text[i] === '\n') {
        line++
        col = 1
      } else {
        col++
      }
    }
    return { code: 'invalidJson', msg, line, col }
  }
  return { code: 'invalidJson', msg, line: null, col: null }
}

const isXmlJsonError = (e: unknown): e is XmlJsonError =>
  isPlainObject(e) && typeof e.code === 'string' && !(e instanceof Error)

const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;')

const escapeAttr = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')

const scalar = (v: unknown): string => {
  if (v === null || v === undefined) return ''
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

const childPath = (path: string, key: string) => (path ? `${path}.${key}` : key)

const buildXml = (value: unknown, o: XmlJsonWriteOptions): string => {
  const prefix = o.attrPrefix
  const indent = Math.max(0, Math.min(10, Math.floor(o.indent) || 0))
  const out: string[] = []

  const line = (depth: number, s: string) => {
    if (indent > 0 && out.length > 0) out.push('\n' + ' '.repeat(indent * depth))
    out.push(s)
  }
  const checkName = (name: string, path: string) => {
    if (!QNAME_RE.test(name)) throw { code: 'badName', name, path } satisfies XmlJsonError
  }
  const checkChars = (s: string, path: string) => {
    if (INVALID_CHAR_RE.test(s)) throw { code: 'badChar', path } satisfies XmlJsonError
    return s
  }
  const isAttrKey = (k: string) => k.length > 0 && k.startsWith(prefix)
  const isSpecialKey = (k: string) => k === TEXT_KEY || k === CDATA_KEY || k === COMMENT_KEY

  type Leaf = { kind: 'text' | 'cdata' | 'comment'; value: string }
  type Item = Leaf | { kind: 'element'; key: string; value: unknown }

  const comment = (s: string) => `<!-- ${s.replace(/-(?=-)/g, '- ')} -->`
  const cdata = (s: string) => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`
  const render = (item: Leaf) =>
    item.kind === 'text' ? escapeText(item.value) : item.kind === 'cdata' ? cdata(item.value) : comment(item.value)

  const writeElement = (name: string, value: unknown, depth: number, path: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, i) => {
        const p = `${path}[${i}]`
        // An array inside an array has no key of its own: its entries become <item>s.
        writeElement(name, Array.isArray(entry) ? { item: entry } : entry, depth, p)
      })
      return
    }
    checkName(name, path)

    let attrs = ''
    const items: Item[] = []
    if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        const v = value[key]
        const p = childPath(path, key)
        if (isAttrKey(key)) {
          const attr = key.slice(prefix.length)
          checkName(attr, p)
          attrs += ` ${attr}="${escapeAttr(checkChars(scalar(v), p))}"`
        } else if (isSpecialKey(key)) {
          const kind = key === TEXT_KEY ? 'text' : key === CDATA_KEY ? 'cdata' : 'comment'
          for (const piece of Array.isArray(v) ? v : [v]) {
            if (piece === null || piece === undefined) continue
            items.push({ kind, value: checkChars(scalar(piece), p) })
          }
        } else {
          items.push({ kind: 'element', key, value: v })
        }
      }
    } else if (value !== null && value !== undefined && value !== '') {
      items.push({ kind: 'text', value: checkChars(scalar(value), path) })
    }

    if (items.length === 0) {
      line(depth, `<${name}${attrs}/>`)
      return
    }
    const only = items[0]
    if (items.length === 1 && only.kind !== 'element') {
      line(depth, `<${name}${attrs}>${render(only)}</${name}>`)
      return
    }
    line(depth, `<${name}${attrs}>`)
    for (const item of items) {
      if (item.kind === 'element') writeElement(item.key, item.value, depth + 1, childPath(path, item.key))
      else line(depth + 1, render(item))
    }
    line(depth, `</${name}>`)
  }

  if (o.declaration) line(0, '<?xml version="1.0" encoding="UTF-8"?>')

  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    const elementKeys = keys.filter((k) => k !== COMMENT_KEY)
    const root = elementKeys[0]
    if (
      elementKeys.length === 1 &&
      !isAttrKey(root) &&
      !isSpecialKey(root) &&
      !Array.isArray(value[root])
    ) {
      // Comments around the root stay outside it, in key order.
      for (const key of keys) {
        if (key === root) {
          writeElement(root, value[root], 0, root)
          continue
        }
        const v = value[key]
        for (const piece of Array.isArray(v) ? v : [v]) {
          if (piece !== null && piece !== undefined) line(0, comment(checkChars(scalar(piece), key)))
        }
      }
      return out.join('')
    }
  }

  if (!QNAME_RE.test(o.rootName)) throw { code: 'badRootName', name: o.rootName } satisfies XmlJsonError
  writeElement(o.rootName, Array.isArray(value) ? { item: value } : value, 0, '')
  return out.join('')
}

export const useXmlJson = () => {
  /**
   * `<` means XML; anything JSON.parse accepts is JSON, and so is text
   * opening with `{` or `[`, so a typo gets a JSON error with its
   * position rather than "unknown format".
   */
  const detectFormat = (text: string): XmlJsonDetected => {
    const trimmed = text.trim()
    if (trimmed.length === 0) return 'empty'
    if (trimmed[0] === '<') return 'xml'
    if (trimmed[0] === '{' || trimmed[0] === '[') return 'json'
    try {
      JSON.parse(trimmed)
      return 'json'
    } catch {
      return 'unknown'
    }
  }

  const xmlToJson = (text: string, opts: XmlJsonReadOptions, indent: number): XmlJsonResult => {
    try {
      const doc = parseXml(text)
      const data = convertDocument(doc, opts)
      return { output: JSON.stringify(data, null, Math.max(0, Math.min(10, indent))), error: null }
    } catch (err) {
      if (isXmlJsonError(err)) return { output: '', error: err }
      return { output: '', error: { code: 'invalidXml', msg: (err as Error).message, line: null, col: null } }
    }
  }

  const jsonToXml = (text: string, opts: XmlJsonWriteOptions): XmlJsonResult => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (err) {
      return { output: '', error: jsonParseError(err, text) }
    }
    try {
      return { output: buildXml(value, opts), error: null }
    } catch (err) {
      if (isXmlJsonError(err)) return { output: '', error: err }
      throw err
    }
  }

  return { detectFormat, xmlToJson, jsonToXml, convertDocument }
}
