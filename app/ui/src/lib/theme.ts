export type ThemeId = 'light' | 'dark'

export function getTheme(): ThemeId {
  return (localStorage.getItem('yaco-theme') as ThemeId) || 'light'
}

/** The bar of the browser or of the installed app has the color of the page. */
export function paintBrowserBar(): void {
  const color = getComputedStyle(document.documentElement).getPropertyValue('--sol-bg').trim()
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
}

export function setTheme(theme: ThemeId): void {
  document.documentElement.setAttribute('data-theme', theme)
  localStorage.setItem('yaco-theme', theme)
  paintBrowserBar()
}

export function toggleTheme(): void {
  setTheme(getTheme() === 'light' ? 'dark' : 'light')
}
