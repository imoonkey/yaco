import { toast } from 'sonner'
import { writeTextToClipboard } from './clipboard'

/** For text that did not get where it had to go. The click is the gesture that a browser
 *  can demand before it lets a page copy. */
export function offerCopy(message: string, text: string): void {
  toast(message, {
    id: 'offer-copy',
    duration: 10_000,
    action: {
      label: 'Copy',
      onClick: () => void writeTextToClipboard(text).then(copied => {
        if (!copied) toast.error('The browser refused the copy')
      }),
    },
  })
}
