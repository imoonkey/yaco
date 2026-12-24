/** All that does not show or that changes the direction of the text around it, but line
 *  breaks, tabs, and the joiner of an emoji. */
const HIDDEN = /(?![\n\t\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** Write hidden characters as `\u202e`: the user must see what the agent asks. */
export const showHidden = (text: string): string =>
  text.replace(HIDDEN, char => `\\u${char.codePointAt(0)!.toString(16).padStart(4, '0')}`)
