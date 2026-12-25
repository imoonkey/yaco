import { useRef, useState } from 'react'
import { ImagePlus, Loader2, X } from 'lucide-react'
import { uploadUrl } from '../hooks/useApi'
import { ImageDialog } from './ImageDialog'
import { attachImages, IMAGE_TYPES, removeImage } from './images'

export function ImageStrip({ urls, uploading = 0, hidesMissing = false, onRemove }: {
  urls: string[]
  /** Not each log has the picture that an agent read. */
  hidesMissing?: boolean
  uploading?: number
  onRemove?: (index: number) => void
}) {
  const [shown, setShown] = useState<number | null>(null)
  if (urls.length + uploading === 0) return null
  return (
    <>
    <ul aria-label="Images" className="flex flex-wrap gap-2">
      {urls.map((url, i) => (
        <li key={url} className="chat-thumb relative">
          <button type="button" title={`Show image ${i + 1}`} onClick={() => setShown(i)} className="block w-full h-full cursor-pointer">
            <img src={url} alt={`Image ${i + 1}`} loading="lazy" onError={hidesMissing ? (e) => { e.currentTarget.closest('li')!.hidden = true } : undefined} className="w-full h-full object-cover" />
          </button>
          {onRemove && (
            <button type="button" aria-label={`Remove image ${i + 1}`} onClick={() => onRemove(i)} className="chat-thumb-remove absolute top-0 right-0">
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
      {Array.from({ length: uploading }, (_, i) => (
        <li key={i} role="status" aria-label="Uploading image" className="chat-thumb flex items-center justify-center">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
        </li>
      ))}
    </ul>
    {shown !== null && urls[shown] !== undefined && <ImageDialog src={urls[shown]} name={`Image ${shown + 1}`} onClose={() => setShown(null)} />}
    </>
  )
}

export function DraftImages({ handle, images, uploading }: { handle: string; images: string[]; uploading: number }) {
  if (images.length + uploading === 0) return null
  return (
    <div className="shrink-0 px-3 pt-2.5">
      <ImageStrip urls={images.map(uploadUrl)} uploading={uploading} onRemove={i => removeImage(handle, images[i]!)} />
    </div>
  )
}

export function AttachButton({ handle, disabled, onAttached }: { handle: string; disabled: boolean; onAttached: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_TYPES}
        multiple
        hidden
        data-testid="chat-image-input"
        onChange={e => {
          void attachImages(handle, [...e.target.files!])
          e.target.value = '' // The same file can be chosen again.
          onAttached()
        }}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label="Attach images"
        title="Attach images"
        onClick={() => inputRef.current!.click()}
        className="chat-round-button"
        data-variant="attach"
      >
        <ImagePlus size={16} aria-hidden="true" />
      </button>
    </>
  )
}
