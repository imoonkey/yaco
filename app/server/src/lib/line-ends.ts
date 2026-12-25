/** The editor has only `\n`. A file with only CRLF goes out with `\n` and gets CRLF back at a save;
 * a mixed one has no line end to give back. */
export function isCrlf(text: string): boolean {
  return text.includes('\r\n') && !/(^|[^\r])\n/.test(text)
}

export const editorText = (text: string): string => isCrlf(text) ? text.replaceAll('\r\n', '\n') : text

export const withCrlf = (text: string): string => text.replace(/\r?\n/g, '\r\n')
