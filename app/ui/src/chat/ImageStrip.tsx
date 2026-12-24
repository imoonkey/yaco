// The images of a message as thumbnails, and the button that adds one to the draft.
import { useRef } from 'react'
import { ImagePlus, Loader2, X } from 'lucide-react'
import { uploadUrl } from '../hooks/useApi'
import { attachImages, IMAGE_TYPES, removeImage } from './images'

export function ImageStrip({ images, uploading = 0, onRemove }: {
  images: string[]
  uploading?: number
  /** Without it the images are sent already. */
  onRemove?: (name: string) => void
}) {
  if (images.length + uploading === 0) return null
  return (
    <ul aria-label="Images" className="flex flex-wrap gap-2">
      {images.map((name, i) => (
        <li key={name} className="chat-thumb relative">
          <img src={uploadUrl(name)} alt={`Image ${i + 1}`} className="w-full h-full object-cover" />
          {onRemove && (
            <button type="button" aria-label={`Remove image ${i + 1}`} onClick={() => onRemove(name)} className="chat-thumb-remove absolute top-0 right-0">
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
  )
}

export function DraftImages({ handle, images, uploading }: { handle: string; images: string[]; uploading: number }) {
  if (images.length + uploading === 0) return null
  return (
    <div className="px-3 pt-2.5">
      <ImageStrip images={images} uploading={uploading} onRemove={name => removeImage(handle, name)} />
    </div>
  )
}

/** A phone offers its photo library and its camera for this input. */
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
