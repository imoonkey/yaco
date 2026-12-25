import { lazyAhead } from '../lib/lazyAhead'

const editor = lazyAhead(() => import('../components/Editor').then(m => m.Editor))
const terminal = lazyAhead(() => import('../components/Terminal').then(m => m.Terminal))
const chatView = lazyAhead(() => import('../chat/ChatView').then(m => m.ChatView))
const markdownPreview = lazyAhead(() => import('./MarkdownPreview').then(m => m.MarkdownPreview))
const diffTab = lazyAhead(() => import('./diff/DiffTab').then(m => m.DiffTab))
const taskScreen = lazyAhead(() => import('../tasks/TaskScreen').then(m => m.TaskScreen))

export const LazyEditor = editor.Part
export const LazyTerminal = terminal.Part
export const LazyChatView = chatView.Part
export const LazyMarkdownPreview = markdownPreview.Part
export const LazyDiffTab = diffTab.Part
export const LazyTaskScreen = taskScreen.Part
export const partsAhead = [editor, terminal, chatView, markdownPreview, diffTab, taskScreen].map(part => part.ahead)
