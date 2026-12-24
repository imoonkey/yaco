/** Whether the user types in an input, which must keep the focus when a pane comes to the
 *  front with no act of the user. */
export function isTyping(): boolean {
  return document.activeElement?.matches('input, textarea, [contenteditable="true"]') ?? false
}
