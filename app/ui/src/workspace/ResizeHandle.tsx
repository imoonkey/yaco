interface ResizeHandleProps { onMouseDown: (e: React.MouseEvent) => void; isDragging: boolean }

export function VResizeHandle({ onMouseDown, isDragging }: ResizeHandleProps) {
  return <div onMouseDown={onMouseDown} data-dragging={isDragging || undefined} className="resize-handle resize-handle-v" />
}

export function HResizeHandle({ onMouseDown, isDragging }: ResizeHandleProps) {
  return <div onMouseDown={onMouseDown} data-dragging={isDragging || undefined} className="resize-handle resize-handle-h" />
}
