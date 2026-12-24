// Parts of the workspace that load when the page is idle (`lib/loadAhead.ts`).
import { lazyAhead } from '../lib/lazyAhead'

const chatView = lazyAhead(() => import('../chat/ChatView').then(m => m.ChatView))
const markdownPreview = lazyAhead(() => import('./MarkdownPreview').then(m => m.MarkdownPreview))

export const LazyChatView = chatView.Part
export const LazyMarkdownPreview = markdownPreview.Part
export const partsAhead = [chatView.ahead, markdownPreview.ahead]
