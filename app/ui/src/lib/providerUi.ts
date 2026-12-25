export type ProviderIconKey = 'claude' | 'codex' | 'terminal'

export interface ProviderUiConfig {
  label: string
  icon: ProviderIconKey
  terminal: {
    // Codex writes prose in a light gray that is hard to read on the background of the editor.
    minimumContrastRatio: number
    // The server answers the OSC 10/11/12 queries of Codex; its `false` is a fallback. Those of
    // Claude and a shell stop here, or the answer shows as text. An unknown provider passes.
    suppressOscColorReportQuery: boolean
  }
  canStart: boolean
}

const PROVIDER_UI = {
  claude: {
    label: 'Claude',
    icon: 'claude',
    terminal: { minimumContrastRatio: 1, suppressOscColorReportQuery: true },
    canStart: true,
  },
  codex: {
    label: 'Codex',
    icon: 'codex',
    terminal: {
      minimumContrastRatio: 5,
      suppressOscColorReportQuery: false,
    },
    canStart: true,
  },
  shell: {
    label: 'Shell',
    icon: 'terminal',
    terminal: { minimumContrastRatio: 1, suppressOscColorReportQuery: true },
    canStart: true,
  },
} satisfies Record<string, ProviderUiConfig>

type ProviderId = keyof typeof PROVIDER_UI

const FALLBACK_PROVIDER_UI: ProviderUiConfig = {
  label: 'Terminal',
  icon: 'terminal',
  terminal: { minimumContrastRatio: 1, suppressOscColorReportQuery: false },
  canStart: false,
}

export function getProviderUi(provider?: string | null): ProviderUiConfig {
  if (!provider) return FALLBACK_PROVIDER_UI
  return (PROVIDER_UI as Record<string, ProviderUiConfig>)[provider] ?? FALLBACK_PROVIDER_UI
}

export const startableProviders: ProviderId[] = (Object.keys(PROVIDER_UI) as ProviderId[]).filter(
  (id) => PROVIDER_UI[id].canStart,
)

export const agentProviders = startableProviders.filter(id => id !== 'shell')
