// The images of a draft: each is stored on the server when it is attached, and the draft
// keeps its name. The agent gets the file when the message is sent.
import { useState, type ClipboardEvent, type DragEvent } from 'react'
import { uploadImage } from '../hooks/useApi'
import { chatOwner, getChatSession, updateChatSession, type ChatOwner } from './sessionStore'

/** What both agents take. The list also makes an iPhone convert its HEIC photos. */
export const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp'
/** The limits of the server. */
const MAX_IMAGES = 5
const MAX_MB = 10

async function upload(file: File): Promise<string> {
  // A server that refuses a large body can close the connection before its answer is read.
  if (file.size > MAX_MB * 1024 * 1024) throw new Error(`the image is larger than ${MAX_MB} MB`)
  return uploadImage(file)
}

/** What was attached first is first in the message, also when its upload takes longer. */
const lastBatch = new Map<ChatOwner, Promise<void>>()

/** Attach `files` to the draft of a session, also when its chat closes meanwhile. */
export async function attachImages(handle: string, files: File[]): Promise<void> {
  const owner = chatOwner(handle)
  const { images, uploading } = getChatSession(handle)
  const taken = files.slice(0, Math.max(0, MAX_IMAGES - images.length - uploading))
  const tooMany = taken.length < files.length ? `A message takes at most ${MAX_IMAGES} images.` : null
  updateChatSession(handle, s => ({ uploading: s.uploading + taken.length, imageError: tooMany }))
  const uploads = Promise.allSettled(taken.map(upload))
  const before = lastBatch.get(owner)
  const batch = uploads.then(() => before)
  lastBatch.set(owner, batch)
  await batch
  if (lastBatch.get(owner) === batch) lastBatch.delete(owner)
  const results = await uploads
  const failed = results.find(result => result.status === 'rejected')
  updateChatSession(owner.name, s => ({
    uploading: s.uploading - taken.length,
    images: [...s.images, ...results.flatMap(result => (result.status === 'fulfilled' ? [result.value] : []))],
    imageError: failed ? `Not attached: ${failed.reason instanceof Error ? failed.reason.message : failed.reason}` : s.imageError,
  }))
}

export function removeImage(handle: string, name: string): void {
  updateChatSession(handle, s => ({ images: s.images.filter(image => image !== name), imageError: null }))
}

/** Take the images of a paste. Cells and rich text also bring a picture of themselves:
 *  those are pasted as text. */
export function pasteImages(handle: string, e: ClipboardEvent): void {
  const { files, types } = e.clipboardData
  const images = [...files].filter(file => file.type.startsWith('image/'))
  if (images.length === 0 || (types.includes('text/plain') && types.includes('text/html'))) return
  e.preventDefault()
  void attachImages(handle, images)
}

/** Files can be dropped on the element with these props. While it takes none, a drop does
 *  nothing: the browser would leave the app to open the file. */
export function useImageDrop(handle: string, enabled: boolean) {
  const [over, setOver] = useState(false)
  const isFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')
  return {
    'data-drop': (over && enabled) || undefined,
    onDragOver: (e: DragEvent) => {
      if (!isFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
      setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
    },
    onDrop: (e: DragEvent) => {
      if (!isFiles(e)) return
      e.preventDefault()
      setOver(false)
      if (enabled) void attachImages(handle, [...e.dataTransfer.files])
    },
  }
}
