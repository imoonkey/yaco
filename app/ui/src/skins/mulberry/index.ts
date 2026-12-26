import type { Skin } from '..'

export default {
  id: 'mulberry',
  name: 'Mulberry',
  light: ['#fdfbf8', '#f5f1ec', '#4b434a', '#74479e'],
  dark: ['#211e21', '#1a171a', '#cbc4c8', '#8a5bbd'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
