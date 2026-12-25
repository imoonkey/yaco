import Papa from 'papaparse'

const WIDTH_SAMPLE_ROWS = 200
const MIN_COL_CH = 6
const MAX_COL_CH = 48
const COL_PADDING_CH = 3

export interface DelimitedTable {
  headers: string[]
  rows: string[][]
  widths: number[]
}

// Papa finds the delimiter of a `.csv`: some locales export semicolons.
function delimiterFor(path: string): string {
  return path.toLowerCase().endsWith('.tsv') ? '\t' : ''
}

function columnWidths(headers: string[], rows: string[][]): number[] {
  const sample = rows.slice(0, WIDTH_SAMPLE_ROWS)
  return headers.map((header, col) => {
    const longest = sample.reduce((max, row) => Math.max(max, row[col].length), header.length)
    return Math.min(MAX_COL_CH, Math.max(MIN_COL_CH, longest + COL_PADDING_CH))
  })
}

// Papa goes on after its `errors` (such as a short row), so they are not shown.
export function parseDelimited(text: string, path: string): DelimitedTable {
  const { data } = Papa.parse<string[]>(text, {
    delimiter: delimiterFor(path),
    skipEmptyLines: 'greedy',
  })

  // The widest row decides, so that a short row does not move cells.
  const columnCount = data.reduce((max, row) => Math.max(max, row.length), 0)
  if (columnCount === 0) {
    return { headers: [], rows: [], widths: [] }
  }

  const [head = [], ...body] = data
  const square = (row: string[]) => Array.from({ length: columnCount }, (_, i) => row[i] ?? '')
  const headers = square(head)
  const rows = body.map(square)

  return { headers, rows, widths: columnWidths(headers, rows) }
}
