export const toLf = (text: string): string => text.replace(/\r\n?/g, '\n')

/** That of most lines. */
export function lineEndOf(text: string): '\r\n' | '\n' {
  const crlf = text.split('\r\n').length - 1
  return crlf * 2 > text.split('\n').length - 1 ? '\r\n' : '\n'
}
