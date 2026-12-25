export interface Skin {
  id: string
  name: string
  light: [string, string, string, string]
  dark: [string, string, string, string]
  load: () => Promise<{ default: string }>
}

/** One theme is one folder: delete it and the theme is gone. */
export const SKINS: Skin[] = Object.values(import.meta.glob<Skin>('./*/index.ts', { eager: true, import: 'default' }))
