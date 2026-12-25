export interface Skin {
  /** The name of its folder. */
  id: string
  name: string
  /** Page, chrome, text and accent, for the sample in the picker. */
  light: [string, string, string, string]
  dark: [string, string, string, string]
  load: () => Promise<{ default: string }>
}

/** The themes beside Solarized, which is in index.css. One theme is one folder; delete it and the theme is gone. */
export const SKINS: Skin[] = Object.values(import.meta.glob<Skin>('./*/index.ts', { eager: true, import: 'default' }))
