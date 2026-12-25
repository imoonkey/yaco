// The handlers are on `document`, because a click on the graph can leave the focus on the body.

const TEXT_ENTRY = 'input:not([type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"])'

function focusedElement(e: KeyboardEvent): Element | null {
  return e.target instanceof Element && e.target !== document.body ? e.target : null
}

export function isTaskScreenKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false
  const focused = focusedElement(e)
  return !focused || (!focused.closest(TEXT_ENTRY) && !!focused.closest('[data-task-screen]'))
}

/** The focus is on the graph itself, not on a control beside it that needs Tab and Enter. */
export function isGraphKey(e: KeyboardEvent): boolean {
  const focused = focusedElement(e)
  return !focused || !!focused.closest('[data-layer]')
}
