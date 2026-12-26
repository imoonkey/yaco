import type { Skin } from '..'

export default {
  id: 'mulberry',
  name: 'Mulberry',
  light: ['#fcfaf7', '#f3efeb', '#574d53', '#843b76'],
  dark: ['#232025', '#1c191e', '#b8b2b7', '#924b84'],
  load: () => import('./skin.css?inline'),
} satisfies Skin
