/** The terminal takes a paste that is the path of an image as the image, and gets a paste for
 *  each line and for each 500 characters. So each of these starts with the prefix. */
export const withPrefix = (prefix: string, text: string) =>
  (text.match(/.{1,400}/gu) ?? []).map(part => prefix + part).join('\n')

/** Each line of `text` as a Markdown quote, with one empty line at most between two. */
export const quoteOf = (text: string): string =>
  text.trim().replace(/\n\s*\n/g, '\n\n').split('\n').map(line => (line.trim() ? withPrefix('> ', line) : '>')).join('\n')
