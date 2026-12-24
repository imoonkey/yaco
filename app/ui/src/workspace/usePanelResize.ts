// The size is in the layout tree, not in local state. Only a fixed child is resized; the grow child
// takes the slack. Between two fixed ones, the second gives what the first takes.
import { useCallback, useEffect, useRef, useState } from 'react'
import { minForChild } from './panelLayoutModel'
import type { SplitAxis, SplitChild, SplitNode } from '../hooks/workspaceTypes'

export type BasisResolver = (child: SplitChild, axis: SplitAxis) => number

export interface UsePanelResizeOptions {
  split: SplitNode
  handleIndex: number
  resizeSplitChild: (
    splitId: string,
    childId: string,
    basis: number,
    options?: { counter?: { childId: string; basis: number }; containerBasis?: number },
  ) => void
  containerBasis?: () => number
  minBasis?: BasisResolver
  /** Only during a drag; `relayoutToViewport` handles a resize of the window. */
  maxBasis?: BasisResolver
}

export interface PanelResizeHandle {
  onMouseDown: (e: React.MouseEvent) => void
  isDragging: boolean
  target: { childId: string; min: number; max: number } | null
  setBasis: (basis: number) => void
}

type ResizePlan = {
  axis: SplitAxis
  target: SplitChild
  targetStart: number
  sign: 1 | -1
  counter?: { child: SplitChild; start: number }
}

type ResizeConfig = {
  split: SplitNode
  handleIndex: number
  minBasis: BasisResolver
  maxBasis: BasisResolver
  resizeSplitChild: UsePanelResizeOptions['resizeSplitChild']
  containerBasis?: () => number
}

const clamp = (value: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, value))

function isFixed(child: SplitChild): boolean {
  return typeof child.basis === 'number' && Number.isFinite(child.basis) && child.grow !== true
}

function basisOf(child: SplitChild, fallback: number): number {
  return typeof child.basis === 'number' && Number.isFinite(child.basis) ? child.basis : fallback
}

const registryMin: BasisResolver = (child, axis) => minForChild(child.node, axis)

const noMax: BasisResolver = () => Infinity

function resolvePlan(cfg: ResizeConfig): ResizePlan | null {
  const visible = cfg.split.children.filter((c) => c.hidden !== true)
  const a = visible[cfg.handleIndex]
  const b = visible[cfg.handleIndex + 1]
  if (!a || !b) return null

  const axis = cfg.split.axis
  const aFixed = isFixed(a)
  const bFixed = isFixed(b)

  if (aFixed && bFixed) {
    return {
      axis,
      target: a,
      targetStart: basisOf(a, cfg.minBasis(a, axis)),
      sign: 1,
      counter: { child: b, start: basisOf(b, cfg.minBasis(b, axis)) },
    }
  }
  if (aFixed || bFixed) {
    const resizeFollowing = bFixed && !aFixed
    const target = resizeFollowing ? b : a
    return {
      axis,
      target,
      targetStart: basisOf(target, cfg.minBasis(target, axis)),
      sign: resizeFollowing ? -1 : 1,
    }
  }
  // A basis on the grow child would leave the split without a child that takes the slack.
  return null
}

/** The clamp is on the delta, so that the limits of both children hold. */
function commit(cfg: ResizeConfig, plan: ResizePlan, targetRaw: number): void {
  const targetMin = cfg.minBasis(plan.target, plan.axis)
  const targetMax = cfg.maxBasis(plan.target, plan.axis)
  const counterFloor = plan.counter
    ? plan.counter.start - cfg.minBasis(plan.counter.child, plan.axis)
    : Infinity

  const lo = targetMin - plan.targetStart
  // When max < min, min wins.
  const hi = Math.max(lo, Math.min(targetMax - plan.targetStart, counterFloor))
  const delta = clamp(targetRaw - plan.targetStart, lo, hi)

  cfg.resizeSplitChild(cfg.split.id, plan.target.node.id, plan.targetStart + delta, {
    counter: plan.counter
      ? { childId: plan.counter.child.node.id, basis: plan.counter.start - delta }
      : undefined,
    containerBasis: cfg.containerBasis?.(),
  })
}

export function usePanelResize(opts: UsePanelResizeOptions): PanelResizeHandle {
  const { split, handleIndex, resizeSplitChild } = opts
  const minBasis = opts.minBasis ?? registryMin
  const maxBasis = opts.maxBasis ?? noMax
  const containerBasis = opts.containerBasis

  const [isDragging, setIsDragging] = useState(false)

  // The document listeners attach once and must not read old props.
  const cfgRef = useRef<ResizeConfig>({ split, handleIndex, minBasis, maxBasis, resizeSplitChild, containerBasis })
  useEffect(() => {
    cfgRef.current = { split, handleIndex, minBasis, maxBasis, resizeSplitChild, containerBasis }
  })

  const dragRef = useRef<{ plan: ResizePlan; startPointer: number } | null>(null)

  // From the frozen start, so that the size does not drift.
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const pos = drag.plan.axis === 'col' ? e.clientY : e.clientX
      const targetRaw = drag.plan.targetStart + drag.plan.sign * (pos - drag.startPointer)
      commit(cfgRef.current, drag.plan, targetRaw)
    }
    const onUp = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setIsDragging(false)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [])

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    const plan = resolvePlan(cfgRef.current)
    if (!plan) return
    dragRef.current = { plan, startPointer: plan.axis === 'col' ? e.clientY : e.clientX }
    setIsDragging(true)
    e.preventDefault()
  }, [])

  const setBasis = useCallback((basis: number) => {
    const cfg = cfgRef.current
    const plan = resolvePlan(cfg)
    if (!plan) return
    commit(cfg, plan, basis)
  }, [])

  const livePlan = resolvePlan({ split, handleIndex, minBasis, maxBasis, resizeSplitChild })
  const target = livePlan
    ? {
        childId: livePlan.target.node.id,
        min: minBasis(livePlan.target, livePlan.axis),
        max: maxBasis(livePlan.target, livePlan.axis),
      }
    : null

  return { onMouseDown, isDragging, target, setBasis }
}
