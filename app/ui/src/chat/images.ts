import { useState, type ClipboardEvent, type DragEvent } from 'react'
import { uploadFile, uploadImage } from '../hooks/useApi'
import { appendToDraft } from './dictation'
import { chatOwner, getChatSession, updateChatSession, type ChatOwner } from './sessionStore'

/** What both agents take. The list also makes an iPhone convert its HEIC photos. */
export const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp'
/** The limits of the server. */
const MAX_FILES = 5
const MAX_MB = 10

/** A system can give no type. */
const isImage = ({ type, name }: File) => IMAGE_TYPES.split(',').includes(type) || (type === '' && /\.(png|jpe?g|gif|webp)$/i.test(name))

/** The name of an image, or the path of another file. */
async function upload(file: File): Promise<string> {
  // A server that refuses a large body can close the connection before its answer is read.
  if (file.size > MAX_MB * 1024 * 1024) throw new Error(`${isImage(file) ? 'the image' : file.name} is larger than ${MAX_MB} MB`)
  return isImage(file) ? uploadImage(file) : uploadFile(file)
}

/** What was attached first is first in the message, also when its upload takes longer. */
const lastBatch = new Map<ChatOwner, Promise<void>>()

/** An image goes beside the text. Of any other file the draft gets the path, and the agent reads it. */
export async function attachFiles(handle: string, files: File[]): Promise<void> {
  const owner = chatOwner(handle)
  const { images, uploading } = getChatSession(handle)
  const taken = files.slice(0, Math.max(0, MAX_FILES - images.length - uploading))
  const tooMany = taken.length < files.length ? `A message takes at most ${MAX_FILES} images and files at a time.` : null
  updateChatSession(handle, s => ({ uploading: s.uploading + taken.length, imageError: tooMany }))
  const uploads = Promise.allSettled(taken.map(upload))
  const before = lastBatch.get(owner)
  const batch = uploads.then(() => before)
  lastBatch.set(owner, batch)
  await batch
  if (lastBatch.get(owner) === batch) lastBatch.delete(owner)
  const results = await uploads
  const done = results.flatMap((result, i) => (result.status === 'fulfilled' ? [{ value: result.value, isImage: isImage(taken[i]!) }] : []))
  const failed = results.find(result => result.status === 'rejected')
  updateChatSession(owner.name, s => ({
    uploading: s.uploading - taken.length,
    images: [...s.images, ...done.filter(file => file.isImage).map(file => file.value)],
    imageError: failed ? `Not attached: ${failed.reason instanceof Error ? failed.reason.message : failed.reason}` : s.imageError,
  }))
  const paths = done.filter(file => !file.isImage).map(file => file.value)
  if (paths.length > 0) appendToDraft(owner.name, `${paths.join(' ')} `)
}

export function removeImage(handle: string, name: string): void {
  updateChatSession(handle, s => ({ images: s.images.filter(image => image !== name), imageError: null }))
}

/** Cells and rich text also bring a picture of themselves: those are pasted as text. */
export function pasteFiles(handle: string, e: ClipboardEvent): void {
  const { files, types } = e.clipboardData
  if (files.length === 0 || (types.includes('text/plain') && types.includes('text/html'))) return
  e.preventDefault()
  void attachFiles(handle, [...files])
}

/** A folder looks like a file of no type, and cannot be read as one. */
const isFolder = (item: DataTransferItem) => item.webkitGetAsEntry?.()?.isDirectory === true

/** While the element takes no files, a drop does nothing: the browser would leave the app to open
 * the file. */
export function useFileDrop(handle: string, enabled: boolean) {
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
      if (!enabled) return
      if ([...e.dataTransfer.items ?? []].some(isFolder)) updateChatSession(handle, () => ({ imageError: 'Not attached: a folder. Write its path.' }))
      else void attachFiles(handle, [...e.dataTransfer.files])
    },
  }
}
