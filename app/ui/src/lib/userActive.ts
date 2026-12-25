const ACTIVE_MS = 60_000

let lastInputAt = -Infinity
for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel']) {
  window.addEventListener(type, () => { lastInputAt = Date.now() }, { capture: true, passive: true })
}

/** The user is at this page now, and does not only have it open. */
export const isUserActive = (): boolean => document.hasFocus() && Date.now() - lastInputAt < ACTIVE_MS
