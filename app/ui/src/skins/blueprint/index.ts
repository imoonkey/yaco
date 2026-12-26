import type { Skin } from '..'

export default {
  id: 'blueprint',
  name: 'Blueprint',
  light: ['#fbfcfe', '#f2f4f9', '#3d4861', '#2b4db5'],
  dark: ['#1b2334', '#141b2a', '#bfc6d3', '#3967c1'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
