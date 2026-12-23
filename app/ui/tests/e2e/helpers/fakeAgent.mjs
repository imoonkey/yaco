// Stands in for an agent TUI in a tmux pane: node fakeAgent.mjs <provider> <log>.
// Pasted or typed text and Enter become a user record of the log, Escape becomes an
// interrupt. It answers nothing; the spec writes the replies. A message that starts
// with "wait:" is queued and logged only after an Escape. The last line of the screen
// is an input box with a hint in it, drawn as the provider draws it; Ctrl+U clears it.
// A path of an image that is a paste of its own becomes a mark a moment later. An Enter
// before that is lost, as in Claude.
import { appendFileSync, existsSync } from 'node:fs'
import { RECORDS, toLines } from './providerLog.mjs'

const [provider, log] = process.argv.slice(2)
const records = RECORDS[provider]
let n = 9000
let input = ''
let pasting = false
let pasted = ''
let images = []
let reading = 0
const READ_MS = 300

function endPaste() {
  if (!/^\/\S+\.(png|jpg|gif|webp)$/.test(pasted) || !existsSync(pasted)) input += pasted
  else {
    const path = pasted
    reading++
    setTimeout(() => {
      reading--
      images.push(path)
      input += `[Image #${images.length}] `
      draw()
    }, READ_MS)
  }
  pasted = ''
}
let queue = []
const [glyph, hint] = provider === 'claude' ? ['❯\u00a0', 'Run the tests.'] : ['› ', 'Ask anything']
const draw = () => process.stdout.write(`\r\x1b[2K${glyph}${input.split('\n')[0] || `\x1b[2m${hint}\x1b[0m`}`)
const append = (made) => appendFileSync(log, toLines(made))

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf-8')
process.stdout.write('\x1b[?2004h') // Bracketed paste, so a pasted newline is not Enter.
process.stdout.write('FAKE AGENT READY\r\n')
draw()
process.stdin.on('data', (data) => {
  for (const part of data.split(/(\x1b\[200~|\x1b\[201~|\x1b(?!\[)|\r|\x15)/)) {
    if (part === '\x1b[200~') pasting = true
    else if (part === '\x1b[201~') {
      pasting = false
      endPaste()
    } else if (pasting) pasted += part.replaceAll('\r', '\n') // tmux pastes a newline as CR.
    else if (part === '\r' && reading > 0) continue
    else if (part === '\r') {
      if (input.startsWith('wait:')) queue.push(input)
      else if (images.length > 0) append(records.userWithImages(n++, input, images))
      else if (input.trim()) append(records.user(n++, input))
      input = ''
      images = []
    } else if (part === '\x15') input = ''
    else if (part === '\x1b') {
      append(records.interrupted(n++))
      for (const text of queue) append(records.user(n++, text))
      queue = []
    } else input += part
  }
  draw()
})
