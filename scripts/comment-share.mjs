#!/usr/bin/env node
// Usage:
//   node scripts/comment-share.mjs [--files]      share of comment lines in the product code
//   node scripts/comment-share.mjs --proof A [B]  A and B (default: the working tree) differ only in comments
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const TEST = /(^|\/)(tests?|e2e|__tests__|fixtures)\/|\.(test|spec)\.|(^|\/)test-/
const DIRECTIVE = /^#!|^\/\/\/\s*<|sourceMappingURL|[@#]__(?:PURE|NO_SIDE_EFFECTS)__|@vite-ignore|webpack[A-Z]\w+:|@vitest-environment|@ts-(?:expect-error|ignore|nocheck|check)|eslint-(?:disable|enable)|\b(?:istanbul|v8|c8) ignore|(?:prettier|biome)-ignore|@jsx|@license|@type\b|@deprecated|@preserve|^\/\*!|^\/\*\s*(?:global|eslint)\b/
const CSS_TOKEN = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)|\/\*[\s\S]*?\*\/|\s+|./g

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 })
const lines = (text) => text.split('\n').filter(Boolean)

function parse(name, text) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  if (file.parseDiagnostics.length) throw new Error(`${name}: syntax error, cannot compare`)
  return file
}

const isJsDoc = (node) => node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode
const isJsxComment = (node) => ts.isJsxExpression(node) && !node.expression && !node.dotDotDotToken

/** Calls `leaf` for each token, with its comments, and `enter` / `leave` for each other node. */
function walk(file, { enter = () => {}, leave = () => {}, leaf }) {
  const text = file.text
  const visit = (node) => {
    const children = node.getChildren(file).filter((child) => !isJsDoc(child))
    if (children.length === 0) {
      const ranges = node.kind === ts.SyntaxKind.JsxText || node.getStart(file) === node.pos ? [] : [
        ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
        ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ]
      const comments = [...new Map(ranges.map((range) => [range.pos, range])).values()]
      leaf(node, comments)
      return
    }
    enter(node)
    children.forEach(visit)
    leave(node)
  }
  visit(file)
}

/** The text that React gets for a JSX text: lines trimmed, empty lines dropped. */
function jsxText(raw) {
  if (!raw.includes('\n')) return raw
  const parts = raw.split('\n')
  return parts
    .map((part, i) => {
      const start = i === 0 ? part : part.replace(/^[ \t\r]+/, '')
      return i === parts.length - 1 ? start : start.replace(/[ \t\r]+$/, '')
    })
    .filter(Boolean)
    .join(' ')
}

function directive(comment) {
  const tsDirective = comment.match(/@ts-[a-z-]+/)
  return tsDirective ? tsDirective[0] : comment.replace(/\s+--\s[\s\S]*$/, '').replace(/[\s*/]+$/, '')
}

/** The syntax tree with all its tokens and directives, without the other comments. */
export function fingerprint(name, text) {
  if (name.endsWith('.css')) {
    const tokens = text.match(CSS_TOKEN).map((token) => (/^(\/\*|\s)/.test(token) ? ' ' : token))
    return tokens.filter((token, i) => token !== ' ' || (i > 0 && tokens[i - 1] !== ' '))
  }
  const file = parse(name, text)
  const out = []
  if (text.startsWith('#!')) out.push(text.slice(0, text.indexOf('\n')))
  const lineOf = (pos) => file.getLineAndCharacterOfPosition(pos).line
  let coveredLine = -1
  let skip = 0
  walk(file, {
    enter: (node) => {
      if (isJsxComment(node)) skip++
      if (!skip) out.push(`(${node.kind}`)
    },
    leave: (node) => {
      if (!skip) out.push(')')
      if (isJsxComment(node)) skip--
    },
    leaf: (node, comments) => {
      for (const range of comments) {
        const comment = text.slice(range.pos, range.end)
        if (!DIRECTIVE.test(comment)) continue
        const ownLine = text.slice(text.lastIndexOf('\n', range.pos) + 1, range.pos).trim() === ''
        out.push(`${ownLine ? 'above' : 'inline'} ${directive(comment)}`)
        if (comment.includes('-next-line')) coveredLine = lineOf(range.end) + 1
      }
      if (skip) return
      if (lineOf(node.getStart(file)) === coveredLine) out.push('covered')
      const value = node.kind === ts.SyntaxKind.JsxText ? jsxText(node.text) : node.getText(file)
      if (node.kind !== ts.SyntaxKind.JsxText || value) out.push(`${node.kind} ${value}`)
    },
  })
  return out
}

/** Non-empty lines, and those of them that hold only a comment. */
export function count(name, text) {
  const file = parse(name, text)
  const isComment = new Uint8Array(text.length)
  const mark = (from, to) => isComment.fill(1, from, to)
  walk(file, {
    enter: (node) => isJsxComment(node) && mark(node.getStart(file), node.end),
    leaf: (_node, comments) => comments.forEach((range) => mark(range.pos, range.end)),
  })
  let total = 0
  let comment = 0
  let offset = 0
  for (const line of text.split('\n')) {
    if (line.trim()) {
      total++
      if ([...line.matchAll(/\S/g)].every((match) => isComment[offset + match.index])) comment++
    }
    offset += line.length + 1
  }
  return { total, comment }
}

const percent = ({ comment, total }) => `${((100 * comment) / total).toFixed(1)}%`.padStart(6)
const row = (name, sum) => `${percent(sum)} ${String(sum.comment).padStart(6)} / ${String(sum.total).padStart(6)}  ${name}`

function share(showFiles) {
  const packages = new Map()
  const files = []
  for (const name of lines(git('ls-files', 'cli/src', 'app/server/src', 'app/ui/src', 'packages'))) {
    if (!CODE.test(name) || TEST.test(name)) continue
    const sum = count(name, readFileSync(name, 'utf8'))
    files.push([name, sum])
    const key = name.startsWith('packages/') ? name.split('/').slice(0, 2).join('/') : name.slice(0, name.indexOf('/src/') + 4)
    for (const group of [key, 'all']) {
      const old = packages.get(group) ?? { total: 0, comment: 0 }
      packages.set(group, { total: old.total + sum.total, comment: old.comment + sum.comment })
    }
  }
  if (showFiles) files.sort((a, b) => b[1].comment - a[1].comment).forEach(([name, sum]) => console.log(row(name, sum)))
  for (const [name, sum] of packages) if (name !== 'all') console.log(row(name, sum))
  console.log(row('all', packages.get('all')))
}

function proof(before, after) {
  const read = (rev, name) => (rev ? git('show', `${rev}:${name}`) : readFileSync(name, 'utf8'))
  const changes = lines(git('diff', '--raw', '--no-renames', before, ...(after ? [after] : []))).map((line) => line.split(/[ \t]/))
  const untracked = after ? [] : lines(git('ls-files', '--others', '--exclude-standard'))
  let same = 0
  let docs = 0
  let failed = 0
  const fail = (name, why) => {
    failed++
    console.log(`DIFFERENT  ${name}: ${why}`)
  }
  untracked.forEach((name) => fail(name, 'untracked'))
  for (const [oldMode, mode, , , status, name] of changes) {
    if (name.endsWith('.md')) {
      docs++
      console.log(`doc        ${name}`)
      continue
    }
    if (status !== 'M') {
      fail(name, `status ${status}`)
      continue
    }
    if (oldMode !== `:${mode}`) {
      fail(name, `mode ${oldMode.slice(1)} -> ${mode}`)
      continue
    }
    if (!CODE.test(name) && !name.endsWith('.css')) {
      fail(name, 'this file type has no proof')
      continue
    }
    const a = fingerprint(name, read(before, name))
    const b = fingerprint(name, read(after, name))
    const at = a.findIndex((item, i) => item !== b[i])
    if (at === -1 && a.length === b.length) same++
    else {
      const i = at === -1 ? a.length : at
      fail(name, `"${a.slice(i, i + 4).join(' ')}" -> "${b.slice(i, i + 4).join(' ')}"`)
    }
  }
  console.log(`${same} files with the same code, ${failed} different, ${docs} docs to read`)
  if (failed) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.chdir(git('rev-parse', '--show-toplevel').trim())
  const [mode, before, after] = process.argv.slice(2)
  if (mode === '--proof' && before) proof(before, after)
  else if (!mode || mode === '--files') share(mode === '--files')
  else {
    console.error('usage: comment-share.mjs [--files | --proof <before> [<after>]]')
    process.exitCode = 2
  }
}
