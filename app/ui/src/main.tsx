import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import '@fontsource/jetbrains-mono/600.css'
import '@fontsource/jetbrains-mono/700.css'
import './index.css'
import App from './App.tsx'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { loadAhead } from './lib/loadAhead'
import { refreshSkin } from './lib/skin'
import { paintBrowserBar } from './lib/theme'
import { reloadOnStaleBuild } from './lib/staleBuild'
import { partsAhead } from './workspace/partsAhead'

reloadOnStaleBuild()
refreshSkin()
paintBrowserBar()
loadAhead(partsAhead)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
)
