/** The number of a row while its keys are held. It stands in the free space before the name, so that nothing moves. */
export function ShortcutNumber({ index, title }: { index: number; title: string }) {
  return <span className="shortcut-number text-ui-xs tabular-nums" title={title}>{index}</span>
}
