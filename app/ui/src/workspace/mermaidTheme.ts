import { useSyncExternalStore } from 'react'
import type { MermaidConfig } from 'mermaid'

/** Mermaid calculates with its colors, so it needs the values and not `var()`. */
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--sol-${name}`).trim()

const SERIES = ['blue', 'cyan', 'green', 'yellow', 'orange', 'magenta', 'violet', 'red']

export function mermaidConfig(): MermaidConfig {
  const box = token('code-bg')
  const paper = token('editor-bg')
  const text = token('text-dark')
  const line = token('text')
  const border = token('muted')
  return {
    startOnLoad: false,
    theme: 'base',
    fontFamily: '"trebuchet ms", verdana, arial, sans-serif, var(--font-cjk)',
    themeVariables: {
      darkMode: document.documentElement.dataset.theme === 'dark',
      background: paper,
      primaryColor: box, primaryTextColor: text, primaryBorderColor: border,
      secondaryColor: token('input-bg'), secondaryTextColor: text, secondaryBorderColor: border,
      tertiaryColor: paper, tertiaryTextColor: text, tertiaryBorderColor: border,
      noteBkgColor: token('input-bg'), noteTextColor: text, noteBorderColor: border,
      lineColor: line, textColor: line, edgeLabelBackground: paper,
      ...Object.fromEntries(SERIES.map((name, i) => [`pie${i + 1}`, token(name)])),
      pieStrokeColor: paper, pieOuterStrokeColor: border, pieSectionTextColor: token('on-fill'),
    },
  }
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin'] })
  return () => observer.disconnect()
}

export const useThemeKey = (): string =>
  useSyncExternalStore(subscribe, () => `${document.documentElement.dataset.skin ?? ''} ${document.documentElement.dataset.theme ?? ''}`)
