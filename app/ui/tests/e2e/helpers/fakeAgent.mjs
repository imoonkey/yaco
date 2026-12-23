// Stands in for an agent TUI in a tmux pane: node fakeAgent.mjs <provider> <log>.
// Pasted or typed text and Enter become a user record of the log, Escape becomes an
// interrupt. It answers nothing; the spec writes the replies. A message that starts
// with "wait:" is queued and logged only after an Escape. The screen ends with an input
// box with a hint in it, drawn as the provider draws it; Ctrl+U clears it. Ctrl+G opens a
// permission dialog in its place: Enter logs "APPROVED" and Escape logs "DENIED".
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
let dialog = false
const RULE = '─'.repeat(40)
const [glyph, hint] = provider === 'claude' ? ['❯\u00a0', 'Run the tests.'] : ['\x1b[1m›\x1b[0m ', 'Ask anything']
const box = () => [RULE, `${glyph}${input.split('\n').join('\r\n  ') || `\x1b[2m${hint}\x1b[0m`}`, RULE, '  status line']
const question = () => provider === 'claude'
  ? [RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' esc to cancel', RULE]
  : ['  Would you like to run it?', '\x1b[1;7m› 1. Yes, proceed (y)\x1b[0m', '  2. No', '  Press enter to confirm']
const draw = () => process.stdout.write(`\x1b[H\x1b[J${['FAKE AGENT READY', ...(dialog ? question() : box())].join('\r\n')}`)
const append = (made) => appendFileSync(log, toLines(made))

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf-8')
process.stdout.write('\x1b[?2004h') // Bracketed paste, so a pasted newline is not Enter.
draw()
process.stdin.on('data', (data) => {
  for (const part of data.split(/(\x1b\[200~|\x1b\[201~|\x1b(?!\[)|\r|\x15|\x07)/)) {
    if (part === '\x1b[200~') pasting = true
    else if (part === '\x1b[201~') {
      pasting = false
      endPaste()
    } else if (part === '\x07') dialog = true
    else if (dialog) {
      if (part !== '\r' && part !== '\x1b') continue
      append(records.user(n++, part === '\r' ? 'APPROVED' : 'DENIED'))
      dialog = false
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
