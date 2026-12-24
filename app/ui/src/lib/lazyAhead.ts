import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/** `lazy` for a part that `ahead` can load before its first use. It then draws at once: no
 *  fallback, after which React holds the part back for up to 300 ms. */
export function lazyAhead<P>(load: () => Promise<ComponentType<P>>): {
  Part: LazyExoticComponent<ComponentType<P>>
  ahead: () => Promise<unknown>
} {
  let ready: { default: ComponentType<P> } | null = null
  const loadPart = async () => (ready = { default: await load() })
  // React reads a thenable that resolves in `then` without a wait.
  const atOnce = (part: { default: ComponentType<P> }) => ({ then: (resolve: (value: typeof part) => void) => resolve(part) })
  return { Part: lazy(() => (ready ? atOnce(ready) as Promise<typeof ready> : loadPart())), ahead: loadPart }
}
