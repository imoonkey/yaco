import type { Skin } from '..'

export default {
  id: 'blueprint',
  name: 'Blueprint',
  light: ['#f9fbff', '#eef2fe', '#394d88', '#2443c4'],
  dark: ['#12356f', '#0d2a5c', '#bacbe0', '#2f62d8'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
