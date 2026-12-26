import type { Skin } from '..'

export default {
  id: 'control-room',
  name: 'Control room',
  light: ['#fafaf8', '#eeeeec', '#3e4341', '#0a6f72'],
  dark: ['#1f2020', '#181919', '#c5cac7', '#127f82'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
