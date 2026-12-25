import { offerCopy } from './offerCopy'

/** Longer than the first load of the terminal code on a slow link. */
const UNCLAIMED_MS = 10_000

const fields = new Map<string, HTMLTextAreaElement>()

function textOf(field: HTMLTextAreaElement): string {
  field.remove()
  return field.value
}

/** Takes the keys from the click that starts a session until its input is on the page. Without it
 * the button keeps the focus: the words are lost, and each space starts one more session. */
export function catchTyping(): { giveTo: (session: string) => void; giveBack: () => void } {
  const field = document.createElement('textarea')
  field.setAttribute('aria-label', 'First message')
  field.className = 'fixed top-0 left-0 w-px h-px opacity-0 pointer-events-none'
  // A phone would open its keyboard, and has no keys to lose.
  if (!matchMedia('(pointer: coarse)').matches) {
    document.body.append(field)
    field.focus({ preventScroll: true })
  }
  const giveBack = () => {
    const text = textOf(field)
    if (text.trim()) offerCopy('Not sent: the session did not take input', text)
  }
  return {
    giveBack,
    giveTo: (session) => {
      fields.set(session, field)
      setTimeout(() => {
        if (fields.get(session) !== field) return
        fields.delete(session)
        giveBack()
      }, UNCLAIMED_MS)
    },
  }
}

/** Only for the input that takes the focus next. */
export function takeTyping(session: string): string {
  const field = fields.get(session)
  if (!field) return ''
  fields.delete(session)
  return textOf(field)
}
