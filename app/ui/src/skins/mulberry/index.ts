import type { Skin } from '..'

export default {
  id: 'mulberry',
  name: 'Mulberry',
  light: ['#f9f1f4', '#eee0e8', '#74576d', '#8a559e'],
  dark: ['#33222f', '#2a1b27', '#a2909d', '#8d5ba3'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
