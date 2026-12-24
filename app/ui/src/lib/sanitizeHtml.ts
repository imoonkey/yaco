// The one way for HTML that is made from a text into the page: a file, an agent or a
// diagram chose the text, and a script in the page can do all that the app can do.
import DOMPurify, { type Config } from 'dompurify'

// Of our own: mermaid adds hooks to the shared one.
const purify = DOMPurify(window)
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.hasAttribute('target')) node.setAttribute('rel', 'noopener noreferrer')
})

const DOCUMENT: Config = {
  FORBID_TAGS: ['form', 'style'],
  // `name` can hide a member of `document`. That check of DOMPurify also drops the `id` of
  // headings such as "Links" and "Title", so it is off.
  // A popover or a modal dialog draws above everything, whatever contains it.
  FORBID_ATTR: ['name', 'style', 'popover', 'popovertarget', 'popovertargetaction', 'command', 'commandfor'],
  SANITIZE_DOM: false,
  ADD_ATTR: ['target'],
}

/** A diagram brings its own styles, and has its labels as HTML. */
const DIAGRAM: Config = {
  FORBID_TAGS: ['form'],
  FORBID_ATTR: ['popover', 'popovertarget', 'popovertargetaction', 'command', 'commandfor'],
  ADD_TAGS: ['foreignobject'],
  ADD_ATTR: ['dominant-baseline'],
  HTML_INTEGRATION_POINTS: { foreignobject: true },
}

export const sanitizeHtml = (html: string, kind: 'document' | 'diagram' = 'document'): string =>
  purify.sanitize(html, kind === 'diagram' ? DIAGRAM : DOCUMENT)
