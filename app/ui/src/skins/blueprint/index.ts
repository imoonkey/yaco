import type { Skin } from '..'

export default {
  id: 'blueprint',
  name: 'Blueprint',
  light: ['#fdfdfe', '#f5f7fa', '#364152', '#2459d6'],
  dark: ['#171b24', '#11141b', '#c3cad6', '#3a6fe0'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
