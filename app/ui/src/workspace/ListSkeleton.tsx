/** Stands in for the rows of a sidebar list that has no answer yet. */
export function ListSkeleton() {
  return (
    <div className="changes-skeleton" role="status" aria-label="Loading">
      {['85%', '60%', '72%', '50%'].map(width => <div key={width} className="changes-skeleton-row" style={{ width }} />)}
    </div>
  )
}
