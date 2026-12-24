import { Hono } from 'hono'
import { spawn, execFileSync } from 'child_process'
import { withProject, type ProjectEnv } from '../middleware/project'
import { fail } from '../lib/response'

const MATCH_CAP = 5000

/** A result shows one row, so a longer line is cut to this many characters. */
const LINE_CAP = 500
const CHARS_BEFORE_MATCH = 100

const HARD_IGNORE = ['.git', 'node_modules', 'dist', 'build']

function isRgAvailable(): boolean {
  try {
    execFileSync('rg', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const app = new Hono<ProjectEnv>()

// GET /:project/text — cross-file text search via ripgrep
app.get('/:project/text', withProject, async (c) => {
  const proj = c.var.project
  const q = c.req.query('q')
  if (!q) return fail(c, 400, 'q parameter is required')

  if (!isRgAvailable()) {
    return fail(c, 503, 'ripgrep (rg) is not installed')
  }

  const regex = c.req.query('regex') === 'true'
  const caseSensitive = c.req.query('caseSensitive')
  const wholeWord = c.req.query('wholeWord') === 'true'
  const glob = c.req.query('glob')
  const contextLines = Math.max(0, Math.min(5, Number(c.req.query('context') ?? 1)))

  const args = ['--no-config', '--json', '--line-number', '--column', '--hidden']

  // Case sensitivity: smart-case by default, override if explicit
  if (caseSensitive === 'true') {
    args.push('--case-sensitive')
  } else if (caseSensitive === 'false') {
    args.push('--ignore-case')
  } else {
    args.push('--smart-case')
  }

  if (!regex) args.push('--fixed-strings')
  if (wholeWord) args.push('--word-regexp')
  if (contextLines > 0) args.push('-C', String(contextLines))

  for (const pattern of HARD_IGNORE) {
    args.push('--glob', `!${pattern}`)
  }

  if (glob) args.push('--glob', glob)

  args.push('--', q, '.')

  const startMs = Date.now()
  const rg = spawn('rg', args, { cwd: proj.path, stdio: ['ignore', 'pipe', 'pipe'] })

  let matchCount = 0
  const matchedFiles = new Set<string>()
  let killed = false
  let stderrText = ''

  const { readable, writable } = new TransformStream()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()

  /** A write fails only when the client is gone, and that also stops the search. */
  const gone = () => undefined

  function writeLine(obj: Record<string, unknown>) {
    return writer.write(encoder.encode(JSON.stringify(obj) + '\n')).catch(gone)
  }

  function writeLast(obj: Record<string, unknown>) {
    void writeLine(obj).then(() => writer.close()).catch(gone)
  }

  // Handle spawn errors (e.g., rg vanishes between check and spawn)
  rg.on('error', (err) => {
    killed = true
    writeLast({ type: 'error', message: `Failed to start ripgrep: ${err.message}` })
  })

  // Handle client disconnect
  c.req.raw.signal.addEventListener('abort', () => {
    if (!killed) {
      killed = true
      rg.kill('SIGTERM')
    }
  })

  let remainder = ''

  rg.stdout.setEncoding('utf8')
  rg.stdout.on('data', (chunk: string) => {
    if (killed) return
    remainder += chunk
    const lines = remainder.split('\n')
    remainder = lines.pop()!

    for (const line of lines) {
      if (!line) continue
      try {
        const msg = JSON.parse(line)
        if (msg.type === 'match') {
          const data = msg.data
          const filePath = data.path?.text ?? ''
          const lineNumber = data.line_number
          const submatches = data.submatches ?? []
          const lineText = data.lines?.text?.replace(/\n$/, '') ?? ''

          // rg gives byte offsets; a long line is cut around the match, so find its characters.
          const lineBytes = lineText.length > LINE_CAP ? Buffer.from(lineText) : null
          let at = 0
          let atByte = 0
          for (const sub of submatches) {
            matchCount++
            matchedFiles.add(filePath)
            // Send matched text so client can highlight by string match
            // instead of relying on byte offsets (which differ from JS string indices for non-ASCII)
            const fullMatch: string = sub.match?.text ?? ''
            if (lineBytes) {
              at += lineBytes.toString('utf8', atByte, sub.start).length
              atByte = sub.start
            }
            const start = Math.max(0, at - CHARS_BEFORE_MATCH)
            const matchedText = fullMatch.slice(0, LINE_CAP - CHARS_BEFORE_MATCH)
            writeLine({
              type: 'match',
              file: filePath,
              line: lineNumber,
              matchedText,
              text: lineText.slice(start, start + LINE_CAP),
            })
          }

          if (matchCount >= MATCH_CAP && !killed) {
            killed = true
            rg.kill('SIGTERM')
          }
        } else if (msg.type === 'context') {
          const data = msg.data
          writeLine({
            type: 'context',
            file: data.path?.text ?? '',
            line: data.line_number,
            text: data.lines?.text?.replace(/\n$/, '').slice(0, LINE_CAP) ?? '',
          })
        }
      } catch {
        // skip unparseable lines
      }
    }
  })

  rg.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString().trim()
    if (text) {
      stderrText += text + '\n'
      writeLine({ type: 'error', message: text })
    }
  })

  rg.on('close', (code) => {
    // Non-zero exit with stderr (and not from intentional kill/cap) = error
    if (code && code !== 0 && !killed && stderrText) {
      writeLast({ type: 'error', message: stderrText.trim() })
    } else {
      writeLast({
        type: 'done',
        matchCount,
        fileCount: matchedFiles.size,
        durationMs: Date.now() - startMs,
        capped: matchCount >= MATCH_CAP,
      })
    }
  })

  return new Response(readable, {
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache',
      'Transfer-Encoding': 'chunked',
    },
  })
})

export const searchRoutes = app
