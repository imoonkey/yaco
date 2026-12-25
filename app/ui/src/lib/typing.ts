/** Such an input must keep the focus when a pane comes to the front with no act of the user. */
export function isTyping(): boolean {
  return document.activeElement?.matches('input, textarea, [contenteditable="true"]') ?? false
}

/** The key is for the candidates of an IME; 229 is Safari's word for it. */
export const isImeKey = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229
