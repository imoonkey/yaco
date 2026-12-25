/** All that does not show or that changes the direction of the text, but line breaks, tabs, and
 * the joiner of an emoji. */
const HIDDEN = /(?![\n\t\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** The user must see what the agent asks, so hidden characters become `\u202e`. */
export const showHidden = (text: string): string =>
  text.replace(HIDDEN, char => `\\u${char.codePointAt(0)!.toString(16).padStart(4, '0')}`)
