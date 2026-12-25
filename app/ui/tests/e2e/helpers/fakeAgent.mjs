// Stands in for an agent TUI in a tmux pane: node fakeAgent.mjs <provider> <log>.
// Pasted or typed text and Enter become a user record of the log, Escape becomes an
// interrupt. It answers nothing; the spec writes the replies. A message that starts
// with "wait:" is queued and logged only after an Escape. The screen ends with an input
// box with a hint in it, drawn as the provider draws it; Ctrl+U clears it. Ctrl+G opens a
// permission dialog in its place: Enter logs "APPROVED" and Escape logs "DENIED".
// "request:<JSON>" opens a permission dialog; what the key chose goes to the log.
// "plan-menu:<JSON>" opens the menu of Codex after a plan.
// "ask:<JSON>" opens a question dialog that takes the keys of the provider; its answers go
// to the log and to the hook of the call.
// A path of an image that is a paste of its own becomes a mark a moment later. An Enter
// before that is lost, as in Claude.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { FakeDialog } from '../../../../../cli/test/helpers/fake-dialog.ts'
import { FakePermission } from '../../../../../cli/test/helpers/fake-permission.ts'
import { FakePlan } from '../../../../../cli/test/helpers/fake-plan.ts'
import { FakePlanMenu } from '../../../../../cli/test/helpers/fake-plan-menu.ts'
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
let asked = null
let hook = null
const RULE = '─'.repeat(40)
const [glyph, hint] = provider === 'claude' ? ['❯\u00a0', 'Run the tests.'] : ['\x1b[1m›\x1b[0m ', 'Ask anything']
const box = () => [RULE, `${glyph}${input.split('\n').join('\r\n  ') || `\x1b[2m${hint}\x1b[0m`}`, RULE, '  status line']
const question = () => provider === 'claude'
  ? [RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' esc to cancel', RULE]
  : ['  Would you like to run it?', '\x1b[1;7m› 1. Yes, proceed (y)\x1b[0m', '  2. No', '  Press enter to confirm']
const draw = () => process.stdout.write(`\x1b[H\x1b[J${asked ? asked.screen().replaceAll('\n', '\r\n') : ['FAKE AGENT READY', ...(dialog ? question() : box())].join('\r\n')}`)
const KEYS = { '\x1b[5~': 'PageUp', '\x1b[1;5F': 'C-End', '\x1b[A': 'Up', '\x1b[B': 'Down', '\t': 'Tab', ' ': 'Space', '\r': 'Enter', '\x1b': 'Escape', 1: '1', 2: '2', 3: '3', y: 'y' }
function answer(data) {
  for (const [part, pasted] of data.matchAll(/\x1b\[200~([^]*?)\x1b\[201~|\x1b\[(?:[AB]|5~|1;5F)|[^]/g)) {
    if (pasted !== undefined) asked.paste(pasted.replaceAll('\r', '\n'))
    else if (KEYS[part]) asked.press(KEYS[part])
  }
  if (asked.open) return
  append(records.user(n++, !(asked instanceof FakeDialog) ? `TOOK ${asked.taken}` : `ANSWERED ${asked.submitted.join(' | ')}`))
  if (hook && !/^(denied|refused|stay)/.test(asked.taken)) {
    const { args, home, payload } = hook
    const child = spawn(process.execPath, args, { env: { ...process.env, YACO_HOME: home }, stdio: ['pipe', 'ignore', 'ignore'] })
    child.stdin.end(JSON.stringify({ ...payload, tool_response: asked.response }))
  }
  asked = null
}
function append(made) {
  const moved = `${log}.moved`
  if (!existsSync(moved)) return appendFileSync(log, toLines(made))
  const { path, head, hook } = JSON.parse(readFileSync(moved, 'utf-8'))
  if (!existsSync(path)) {
    spawnSync(process.execPath, hook.args, { env: { ...process.env, ...hook.env }, input: JSON.stringify(hook.payload) })
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    writeFileSync(path, head)
  }
  appendFileSync(path, toLines(made))
}

process.stdin.setRawMode(true)
process.stdin.setEncoding('utf-8')
process.stdout.write('\x1b[?2004h') // Bracketed paste, so a pasted newline is not Enter.
draw()
process.stdout.on('resize', () => {
  if (!asked) return
  asked.width = process.stdout.columns
  draw()
})
process.stdin.on('data', (data) => {
  if (asked) {
    answer(data)
    return draw()
  }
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
      if (input.startsWith('ask:')) {
        const request = JSON.parse(input.slice(4))
        asked = new FakeDialog(provider, request.questions, process.stdout.columns)
        hook = request.hook
      } else if (input.startsWith('plan-menu:')) {
        const request = JSON.parse(input.slice(10))
        asked = new FakePlanMenu(request.plan)
        hook = request.hook
      } else if (input.startsWith('request:')) {
        const { permission, agentType, hook: after } = JSON.parse(input.slice(8))
        const width = process.stdout.columns
        asked = permission.kind === 'plan' ? new FakePlan(permission.plan, width) : new FakePermission(provider, permission, { agentType, width })
        hook = after
      } else if (input.startsWith('wait:')) queue.push(input)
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
