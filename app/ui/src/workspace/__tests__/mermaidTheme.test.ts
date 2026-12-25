// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { mermaidConfig } from '../mermaidTheme'

const root = document.documentElement
afterEach(() => { root.removeAttribute('style'); root.removeAttribute('data-theme') })

it('takes the colors of a diagram from the tokens of the theme on screen', () => {
  root.style.setProperty('--sol-code-bg', '#111111')
  root.style.setProperty('--sol-editor-bg', '#222222')
  expect(mermaidConfig()).toMatchObject({ theme: 'base', themeVariables: { darkMode: false, primaryColor: '#111111', edgeLabelBackground: '#222222' } })
  root.dataset.theme = 'dark'
  root.style.setProperty('--sol-code-bg', '#333333')
  expect(mermaidConfig()).toMatchObject({ themeVariables: { darkMode: true, primaryColor: '#333333' } })
})
