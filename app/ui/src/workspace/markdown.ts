import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { languages } from '@codemirror/language-data'
import { LanguageDescription } from '@codemirror/language'
import { classHighlighter, highlightCode } from '@lezer/highlight'
import { Marked, Renderer, type Token, type Tokens } from 'marked'
import { cjkMarkdown } from '../lib/cjk'
import { lineEndOf, toLf } from '../lib/lineEnds'

// Mermaid is about 500 KB, so not in the main bundle. A failed import (a redeploy under an open
// tab) is not kept, so that the next call tries again.
let mermaidReady: Promise<typeof import('mermaid').default> | null = null
export function loadMermaid(): Promise<typeof import('mermaid').default> {
  if (!mermaidReady) {
    mermaidReady = import('mermaid').then(
      m => m.default,
      (err: unknown) => {
        mermaidReady = null
        throw err
      },
    )
  }
  return mermaidReady
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function parserForCodeFence(lang: string | undefined) {
  const normalized = (lang || '').trim().toLowerCase()
  if (!normalized) return null
  if (normalized === 'ts' || normalized === 'typescript') return javascript({ typescript: true }).language.parser
  if (normalized === 'tsx') return javascript({ typescript: true, jsx: true }).language.parser
  if (normalized === 'js' || normalized === 'javascript') return javascript().language.parser
  if (normalized === 'jsx') return javascript({ jsx: true }).language.parser
  if (normalized === 'json' || normalized === 'jsonc') return json().language.parser
  if (normalized === 'py' || normalized === 'python') return python().language.parser
  if (normalized === 'md' || normalized === 'markdown') return markdown({ codeLanguages: languages }).language.parser

  const match = LanguageDescription.matchLanguageName(languages, normalized, true)
  return match?.support ? match.support.language.parser : null
}

function renderHighlightedCode(text: string, lang: string | undefined): string {
  const parser = parserForCodeFence(lang)
  if (!parser) return escapeHtml(text)

  const tree = parser.parse(text)
  let html = ''
  highlightCode(
    text,
    tree,
    classHighlighter,
    (code, classes) => {
      const escaped = escapeHtml(code)
      html += classes ? `<span class="${classes}">${escaped}</span>` : escaped
    },
    () => {
      html += '\n'
    },
  )
  return html
}

export function renderCodeBlock(text: string, lang: string | undefined): string {
  const languageClass = lang ? ` class="language-${escapeHtml(lang)}"` : ''
  return `<pre><code${languageClass}>${renderHighlightedCode(text, lang)}</code></pre>`
}

export interface Heading {
  id: string
  text: string
  depth: number
  line: number
}

const plainText = (html: string): string => html
  .replace(/<[^>]*>/g, '')
  .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]!)

/** As GitHub makes it, because the links in a document are written for that. */
function slugOf(text: string, taken: Set<string>): string {
  const base = text.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').replace(/\s/g, '-')
  let id = base
  for (let n = 1; taken.has(id); n++) id = `${base}-${n}`
  taken.add(id)
  return id
}

type FrontmatterValue = string | FrontmatterValue[] | { [key: string]: FrontmatterValue }

interface YamlLine {
  indent: number
  text: string
}

// `endLine` keeps the line numbers of the scroll sync correct for the text below.
export function extractFrontmatter(content: string): { raw: string; yaml: string; endLine: number } | null {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(content)
  if (!match) return null
  const raw = match[0]
  const endLine = countNewlines(raw.replace(/\r?\n$/, '')) + 1
  return { raw, yaml: match[1], endLine }
}

function stripQuotes(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]
  if (trimmed.length >= 2 && (quote === '"' || quote === "'") && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseScalar(value: string): FrontmatterValue {
  const trimmed = value.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim()
    return inner ? inner.split(',').map(stripQuotes) : []
  }
  return stripQuotes(trimmed)
}

function keyColonIndex(text: string): number {
  if (text.endsWith(':')) return text.length - 1
  return text.indexOf(': ')
}

function tokenizeYaml(yaml: string): YamlLine[] {
  const lines: YamlLine[] = []
  for (const rawLine of yaml.split('\n')) {
    const line = rawLine.replace(/\t/g, '  ')
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    lines.push({ indent: line.length - line.trimStart().length, text: line.trim() })
  }
  return lines
}

const isItem = ({ text }: YamlLine) => text === '-' || text.startsWith('- ')

// Only the shapes of a frontmatter. Anything else stays a plain string.
function parseYaml(lines: YamlLine[], cursor: { i: number }, indent: number): FrontmatterValue {
  const map: Record<string, FrontmatterValue> = {}
  const list: FrontmatterValue[] = []
  let isList = false

  while (cursor.i < lines.length) {
    const line = lines[cursor.i]
    if (line.indent < indent) break
    if (line.indent > indent) {
      cursor.i += 1
      continue
    }

    // A list can have the indent of its key, and then the next key ends it.
    if (isList && !isItem(line)) break
    if (isItem(line)) {
      isList = true
      list.push(parseScalar(line.text.slice(2)))
      cursor.i += 1
      continue
    }

    const colon = keyColonIndex(line.text)
    if (colon === -1) {
      cursor.i += 1
      continue
    }
    const key = stripQuotes(line.text.slice(0, colon))
    const valueText = line.text.slice(colon + 1).trim()
    cursor.i += 1
    if (valueText !== '') {
      map[key] = parseScalar(valueText)
    } else if (cursor.i < lines.length && (lines[cursor.i].indent > indent || (lines[cursor.i].indent === indent && isItem(lines[cursor.i])))) {
      map[key] = parseYaml(lines, cursor, lines[cursor.i].indent)
    } else {
      map[key] = ''
    }
  }

  return isList ? list : map
}

function renderFrontmatterValue(value: FrontmatterValue): string {
  if (typeof value === 'string') return escapeHtml(value)
  if (Array.isArray(value)) {
    if (value.every(item => typeof item === 'string')) {
      return (value as string[]).map(escapeHtml).join(', ')
    }
    const rows = value.map(item => `<tr><td>${renderFrontmatterValue(item)}</td></tr>`).join('')
    return `<table><tbody>${rows}</tbody></table>`
  }
  return renderFrontmatterTable(value)
}

function renderFrontmatterTable(map: Record<string, FrontmatterValue>): string {
  const rows = Object.entries(map)
    .map(([key, value]) => `<tr><td>${escapeHtml(key)}</td><td>${renderFrontmatterValue(value)}</td></tr>`)
    .join('')
  return `<table><tbody>${rows}</tbody></table>`
}

function renderFrontmatter(yaml: string): string {
  const lines = tokenizeYaml(yaml)
  if (lines.length === 0) return ''
  const parsed = parseYaml(lines, { i: 0 }, lines[0].indent)
  const table = Array.isArray(parsed)
    ? renderFrontmatterValue(parsed)
    : renderFrontmatterTable(parsed as Record<string, FrontmatterValue>)
  return `<div class="markdown-frontmatter">${table}</div>`
}

const marked = new Marked(cjkMarkdown)

function createMarkdownRenderer(onHeading: (heading: Omit<Heading, 'line'>, token: Token) => void) {
  const renderer = new Renderer()
  const ids = new Set<string>()

  renderer.code = ({ text, lang }: Tokens.Code) => {
    if (lang?.toLowerCase() === 'mermaid') {
      return `<div class="mermaid">${escapeHtml(text)}</div>`
    }
    return renderCodeBlock(text, lang)
  }

  renderer.table = (token: Tokens.Table) => {
    const original = Renderer.prototype.table.call(renderer, token)
    return `<div class="table-scroll">${original}</div>`
  }

  // The `/discuss` convention: **Q{n}** or **A{n}**, with a <mark> in the newest round.
  renderer.blockquote = (token: Tokens.Blockquote) => {
    const html = Renderer.prototype.blockquote.call(renderer, token)
    const marker = /^<blockquote>\s*<p>(<mark>)?<strong>(Q|A)\d/.exec(html)
    if (!marker) return html
    const base = marker[2] === 'Q' ? 'discuss-q' : 'discuss-a'
    const cls = marker[1] ? `${base} discuss-new` : base
    return html.replace('<blockquote>', `<blockquote class="${cls}">`)
  }

  renderer.heading = (token: Tokens.Heading) => {
    const { depth, tokens } = token
    const html = renderer.parser.parseInline(tokens)
    const text = plainText(html).trim()
    const id = slugOf(text, ids)
    onHeading({ id, text, depth }, token)
    return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`
  }

  // The sanitizer drops `cart.ts:60`, which looks like a scheme.
  renderer.link = (token: Tokens.Link) =>
    Renderer.prototype.link.call(renderer, /^[^/:?#]+\.\w+:\d/.test(token.href) ? { ...token, href: `./${token.href}` } : token)

  return renderer
}

export function countNewlines(value: string): number {
  let count = 0
  for (const char of value) {
    if (char === '\n') count += 1
  }
  return count
}

export function clampLine(line: number): number {
  if (!Number.isFinite(line)) return 1
  return Math.max(1, Math.round(line))
}

export function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href // A `%` of the path itself.
  }
}

export function resolveRelativePath(currentFile: string, href: string): string {
  const clean = decodeHref(href.split('#')[0].split('?')[0])
  if (clean.startsWith('/')) return clean.slice(1)
  const dir = currentFile.includes('/') ? currentFile.replace(/\/[^/]*$/, '') : ''
  const segments = (dir ? dir + '/' + clean : clean).split('/')
  const resolved: string[] = []
  for (const s of segments) {
    if (s === '.' || s === '') continue
    if (s === '..') resolved.pop()
    else resolved.push(s)
  }
  return resolved.join('/')
}

/** `keepFocus`: the user did something else since the click. */
export type FileLink = { path: string; line?: number; anchor?: string; keepFocus?: boolean }

function isOutside(currentFile: string, path: string): boolean {
  if (path.startsWith('/')) return false
  let depth = currentFile.split('/').length - 1
  return path.split('/').some((part) => {
    if (part === '..') depth--
    else if (part !== '.' && part !== '') depth++
    return depth < 0
  })
}

/** The file that a link of a document names, 'outside' of the project, or null for a link to the web. */
export function fileLink(currentFile: string, href: string, root: string): FileLink | 'outside' | null {
  const at = /^([^?#]*\.\w+):(\d+)(?:[-:]\d+)?$/.exec(href)
  if (href.startsWith('//') || /^[a-z][a-z0-9+.-]*:\/\//i.test(href)) return null
  if (!at && /^[a-z][a-z0-9+.-]*:/i.test(href)) return null
  const [target, hash = ''] = at ? [at[1]!] : href.split('#')
  if (isOutside(currentFile, decodeHref(target!.split('?')[0]!))) return 'outside'
  const line = at?.[2] ?? /^L(\d+)/.exec(hash)?.[1]
  return {
    path: resolveRelativePath(currentFile, target!.startsWith(`${root}/`) ? target!.slice(root.length) : target!),
    ...(line !== undefined ? { line: Number(line) } : hash && { anchor: decodeHref(hash) }),
  }
}

/** With the comment as a quote below line `line`, in a paragraph of its own. Null in a code block that
 * has no end yet. All other bytes stay. */
export function withComment(content: string, line: number, comment: string): string | null {
  const ends = [...content.matchAll(/\r\n|\r|\n/g)]
  const end = ends[line - 1]
  const at = end?.index ?? content.length
  const eol = end?.[0] ?? lineEndOf(content)
  const quote = toLf(comment).trim().split('\n').map(text => `> ${text}`.trimEnd()).join(eol)
  const rest = content.slice(at + (end?.[0].length ?? 0))
  const isApart = rest === '' || /^[ \t]*(?:[\r\n]|$)/.test(rest)
  if (isOpenFence(marked.lexer(toLf(content.slice(0, at))).at(-1))) return null
  return `${content.slice(0, at)}${eol}${eol}${quote}${isApart ? '' : eol}${content.slice(at)}`
}

function isOpenFence(token: Token | undefined): boolean {
  if (token?.type !== 'code' || token.codeBlockStyle === 'indented') return false
  const lines = token.raw.trimEnd().split('\n')
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0]!)?.[1]
  const end = lines.length > 1 ? /^ {0,3}(`{3,}|~{3,})$/.exec(lines.at(-1)!)?.[1] : undefined
  return fence !== undefined && !end?.startsWith(fence)
}

/** The line of each heading, also in a quote or a list. */
function headingLines(tokens: Token[], from: number, lines = new Map<Token, number>()): Map<Token, number> {
  let line = from
  for (const token of tokens) {
    if (token.type === 'heading') lines.set(token, line)
    if (token.type === 'list') headingLines(token.items as Token[], line, lines)
    else if (token.type === 'blockquote' || token.type === 'list_item') headingLines(token.tokens ?? [], line, lines)
    line += countNewlines(token.raw)
  }
  return lines
}

export const renderMarkdown = (source: string): string => readMarkdown(source).html

export function readMarkdown(source: string): { html: string; headings: Heading[] } {
  const content = toLf(source) // As the lexer reads it, so that the lines count right.
  const headings: Heading[] = []
  let lines = new Map<Token, number>()
  const renderer = createMarkdownRenderer((heading, token) => {
    headings.push({ ...heading, line: lines.get(token) ?? currentLine })
  })
  let html = ''
  let body = content
  let currentLine = 1

  const frontmatter = extractFrontmatter(content)
  if (frontmatter) {
    const fmHtml = renderFrontmatter(frontmatter.yaml)
    if (fmHtml) {
      html += `<div class="markdown-block" data-source-line-start="1" data-source-line-end="${frontmatter.endLine}">${fmHtml}</div>`
    }
    body = content.slice(frontmatter.raw.length)
    currentLine = frontmatter.endLine + 1
  }

  const options = { ...marked.defaults, renderer, breaks: true }
  const tokens = marked.lexer(body, options)
  let cursor = 0

  for (const token of tokens) {
    const raw = token.raw ?? ''
    const start = raw ? body.indexOf(raw, cursor) : cursor
    const resolvedStart = start >= 0 ? start : cursor
    currentLine += countNewlines(body.slice(cursor, resolvedStart))

    if (token.type === 'space') {
      currentLine += countNewlines(raw)
      cursor = resolvedStart + raw.length
      continue
    }

    const lineStart = currentLine
    const trimmedRaw = raw.replace(/\n+$/, '')
    const lineEnd = trimmedRaw ? lineStart + countNewlines(trimmedRaw) : lineStart
    lines = headingLines([token], currentLine)
    const blockHtml = marked.parser([token], options)

    if (blockHtml.trim()) {
      html += `<div class="markdown-block" data-source-line-start="${lineStart}" data-source-line-end="${lineEnd}">${blockHtml}</div>`
    }

    currentLine += countNewlines(raw)
    cursor = resolvedStart + raw.length
  }

  return { html, headings }
}
