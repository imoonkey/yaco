// Which key presses belong to the task screen. Its handlers are on `document`, because a
// click on the graph can leave the focus on the body.

const TEXT_ENTRY = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** The key is for the task screen: no other part of the app has the focus or used the key,
 *  nobody types a text, and it is not a shortcut of the browser or the app. */
export function isTaskScreenKey(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false
  const focused = document.activeElement
  if (!focused || focused === document.body) return true
  return !focused.closest(TEXT_ENTRY) && !!focused.closest('[data-task-screen]')
}

/** The focus is on the graph itself, not on a control beside it that needs Tab and Enter. */
export function isGraphFocused(): boolean {
  const focused = document.activeElement
  return !focused || focused === document.body || !!focused.closest('svg')
}
