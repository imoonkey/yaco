import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { DialogShell } from '../components/DialogShell'

/** Outside the list: a row there clips what it holds. A click goes to the real size and back. */
export function ImageDialog({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const [full, setFull] = useState(false)
  return createPortal(
    <DialogShell
      onClose={onClose} overlayClassName="z-[1000] items-center justify-center" ariaLabelledBy="chat-image-title"
      className="chat-image-dialog flex flex-col"
    >
      <div className="shrink-0 flex items-center gap-2 pl-3 text-ui-md" style={{ color: 'var(--sol-text)' }}>
        <span id="chat-image-title" className="flex-1 truncate font-semibold">{name}</span>
        <button type="button" onClick={onClose} aria-label="Close" className="chat-image-close cursor-pointer"><X size={16} aria-hidden="true" /></button>
      </div>
      <div className="min-h-0 overflow-auto overscroll-contain">
        <button
          type="button" aria-label={full ? 'Fit the window' : 'Show the real size'} onClick={() => setFull(!full)}
          className="block" style={{ cursor: full ? 'zoom-out' : 'zoom-in' }}
        >
          <img src={src} alt={name} data-full={full || undefined} />
        </button>
      </div>
    </DialogShell>,
    document.body,
  )
}
