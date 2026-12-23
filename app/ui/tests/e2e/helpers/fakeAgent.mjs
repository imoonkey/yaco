// Stands in for an agent TUI in a tmux pane: node fakeAgent.mjs <provider> <log>.
// Pasted or typed text and Enter become a user record of the log, Escape becomes an
// interrupt. It answers nothing; the spec writes the replies.
import { appendFileSync } from 'node:fs'
import { RECORDS, toLines } from './providerLog.mjs'

const [provider, log] = process.argv.slice(2)
const records = RECORDS[provider]
let n = 9000
let input = ''
let pasting = false
const append = (made) => appendFileSync(log, toLines(made))

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf-8')
process.stdout.write('\x1b[?2004h') // Bracketed paste, so a pasted newline is not Enter.
process.stdout.write('FAKE AGENT READY\r\n')
process.stdin.on('data', (data) => {
  for (const part of data.split(/(\x1b\[200~|\x1b\[201~|\x1b(?!\[)|\r)/)) {
    if (part === '\x1b[200~' || part === '\x1b[201~') pasting = part === '\x1b[200~'
    else if (pasting) input += part.replaceAll('\r', '\n') // tmux pastes a newline as CR.
    else if (part === '\r') {
      if (input.trim()) append(records.user(n++, input))
      input = ''
    } else if (part === '\x1b') append(records.interrupted(n++))
    else input += part
  }
})
