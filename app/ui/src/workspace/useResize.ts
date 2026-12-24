import { useState, useCallback, useRef, useEffect } from 'react'

/** The width of a pane at the right edge, dragged by its left border. */
export function useResize(initial: number, min: number, max: () => number) {
  const [size, setSize] = useState(initial)
  const [isDragging, setIsDragging] = useState(false)
  const dragging = useRef(false)
  const startPos = useRef(0)
  const startSize = useRef(0)
  const maxRef = useRef(max)
  useEffect(() => { maxRef.current = max })

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    dragging.current = true; setIsDragging(true)
    startPos.current = e.clientX
    startSize.current = size; e.preventDefault()
  }, [size])

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!dragging.current) return
      setSize(Math.min(maxRef.current(), Math.max(min, startSize.current + startPos.current - e.clientX)))
    }
    const onMouseUp = () => { dragging.current = false; setIsDragging(false) }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    return () => { document.removeEventListener('mousemove', onMouseMove); document.removeEventListener('mouseup', onMouseUp) }
  }, [min])

  return { size, isDragging, onMouseDown }
}
