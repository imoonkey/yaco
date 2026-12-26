import { toast } from 'sonner'
import { writeTextToClipboard } from './clipboard'
import { offerPlace } from './toastPlace'

/** The click is the gesture that a browser can demand before it lets a page copy. `onDone`: the user
 * copied the text or closed the offer. */
export function offerCopy(message: string, text: string, id?: string, onDone?: () => void): void {
  toast(message, {
    id,
    duration: 30_000,
    position: offerPlace(),
    onDismiss: onDone,
    action: {
      label: 'Copy',
      onClick: () => void writeTextToClipboard(text).then(copied => {
        if (copied) onDone?.()
        else toast.error('The browser refused the copy')
      }),
    },
  })
}
