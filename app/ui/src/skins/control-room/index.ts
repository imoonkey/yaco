import type { Skin } from '..'

export default {
  id: 'control-room',
  name: 'Control room',
  light: ['#f9fbfa', '#edf0ee', '#484e4b', '#27694a'],
  dark: ['#1a1d1c', '#212423', '#b0b5b2', '#367858'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
