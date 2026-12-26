import type { Skin } from '..'

export default {
  id: 'blueprint',
  name: 'Blueprint',
  light: ['#fdfdfe', '#f1f4f8', '#364152', '#2459d6'],
  dark: ['#171b24', '#11141b', '#c3cad6', '#3a6fe0'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
