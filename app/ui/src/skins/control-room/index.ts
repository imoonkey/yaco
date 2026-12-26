import type { Skin } from '..'

export default {
  id: 'control-room',
  name: 'Control room',
  light: ['#fafaf8', '#f0f0ee', '#3e4341', '#0a6f72'],
  dark: ['#1f2020', '#161717', '#c5cac7', '#127f82'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
