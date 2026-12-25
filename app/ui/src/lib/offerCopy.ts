import { toast } from 'sonner'
import { writeTextToClipboard } from './clipboard'

/** The click is the gesture that a browser can demand before it lets a page copy. */
export function offerCopy(message: string, text: string, id?: string): void {
  toast(message, {
    id,
    duration: 30_000,
    action: {
      label: 'Copy',
      onClick: () => void writeTextToClipboard(text).then(copied => {
        if (!copied) toast.error('The browser refused the copy')
      }),
    },
  })
}
