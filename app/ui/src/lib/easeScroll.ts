const EASE = 0.2

/** One frame of the way to `top`. True when it is there, or at the end of the content. */
export function easeScroll(el: Element, top: number): boolean {
  const from = el.scrollTop
  const left = top - from
  if (Math.abs(left) < 1) return true
  // Safari cuts `scrollTop` to a full pixel, so a smaller step down would move nothing.
  el.scrollTop = from + Math.sign(left) * Math.max(1, Math.abs(left) * EASE)
  return el.scrollTop === from
}
