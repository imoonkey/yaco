import type { Skin } from '..'

export default {
  id: 'control-room',
  name: 'Control room',
  light: ['#eef4eb', '#d5e2d5', '#445c51', '#3b7d62'],
  dark: ['#192a22', '#22372c', '#9dada2', '#3a7d61'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
