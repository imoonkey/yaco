// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ComposeTray } from '../ComposeTray'
import type { InteractionState, VoiceProvider } from '../../hooks/useVoice'

afterEach(cleanup)

function renderTray(over: Partial<Parameters<typeof ComposeTray>[0]> = {}) {
  const props = {
    target: null,
    instances: [],
    onSelectTarget: vi.fn(),
    state: 'composing' as InteractionState,
    elapsedMs: 0,
    appendText: null,
    capability: { status: 'ready' as const, maxUploadBytes: 20_000_000 },
    availableProviders: ['codex', 'groq'] as VoiceProvider[],
    provider: 'codex' as VoiceProvider,
    onProviderChange: vi.fn(),
    formatterAvailable: true,
    autoFormat: true,
    onAutoFormatChange: vi.fn(),
    errorMessage: null,
    notice: null,
    onRecord: vi.fn(),
    onStop: vi.fn(),
    onConfirm: vi.fn(),
    onCopy: vi.fn(),
    onClose: vi.fn(),
    onRetry: vi.fn(),
    onFormat: vi.fn(async (text: string) => ({ text, ok: true })),
    ...over,
  }
  return { ...render(<ComposeTray {...props} />), props }
}

describe('ComposeTray voice preferences', () => {
  it('shows only available providers and reports explicit selection', () => {
    const { props } = renderTray({ availableProviders: ['groq'], provider: 'groq' })

    const select = screen.getByRole('combobox', { name: 'Transcription provider' })
    expect(screen.queryByRole('option', { name: 'Codex' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Groq' })).toBeTruthy()
    fireEvent.change(select, { target: { value: 'groq' } })
    expect(props.onProviderChange).toHaveBeenCalledWith('groq')
  })

  it.each(['requesting_permission', 'recording', 'transcribing'] as InteractionState[])(
    'disables both preferences while %s',
    (state) => {
      renderTray({ state })
      expect((screen.getByRole('combobox', { name: 'Transcription provider' }) as HTMLSelectElement).disabled).toBe(true)
      expect((screen.getByRole('checkbox', { name: 'Auto format' }) as HTMLInputElement).disabled).toBe(true)
    },
  )

  it('enables provider selection and auto-format after an error', () => {
    renderTray({ state: 'error', errorMessage: 'Transcription failed.' })
    expect((screen.getByRole('combobox', { name: 'Transcription provider' }) as HTMLSelectElement).disabled).toBe(false)
    expect((screen.getByRole('checkbox', { name: 'Auto format' }) as HTMLInputElement).disabled).toBe(false)
  })

  it('disables unavailable formatting controls with an honest explanation', () => {
    renderTray({ formatterAvailable: false, autoFormat: false })
    fireEvent.change(screen.getByRole('textbox', { name: 'Compose input' }), { target: { value: 'draft' } })

    const autoFormat = screen.getByRole('checkbox', { name: 'Auto format' }) as HTMLInputElement
    const format = screen.getByRole('button', { name: 'Format' }) as HTMLButtonElement
    expect(autoFormat.disabled).toBe(true)
    expect(format.disabled).toBe(true)
    expect(format.title).toBe('Formatter unavailable')
  })
})

describe('ComposeTray format', () => {
  const input = () => screen.getByRole('textbox', { name: 'Compose input' }) as HTMLTextAreaElement
  const startFormat = () => {
    let finish = (_text: string) => {}
    const onFormat = vi.fn(() => new Promise<{ text: string; ok: boolean }>((resolve) => {
      finish = (text) => resolve({ text, ok: true })
    }))
    const view = renderTray({ onFormat })
    fireEvent.change(input(), { target: { value: 'first' } })
    fireEvent.click(screen.getByRole('button', { name: 'Format' }))
    return { ...view, finish: (text: string) => act(async () => finish(text)) }
  }

  it('replaces the draft that it was asked for', async () => {
    const { finish } = startFormat()
    await finish('First.')
    expect(input().value).toBe('First.')
  })

  it('keeps what the user typed while it ran', async () => {
    const { finish } = startFormat()
    fireEvent.change(input(), { target: { value: 'first and second' } })
    await finish('First.')
    expect(input().value).toBe('first and second')
    expect(screen.getByRole('status').textContent).toContain('draft changed')
  })

  it('does not write into the draft of the next tray', async () => {
    const { finish, rerender, props } = startFormat()
    rerender(<ComposeTray {...props} state="idle" />)
    await finish('First.')
    rerender(<ComposeTray {...props} state="composing" />)
    expect(input().value).toBe('')
  })

  it('says nothing in the next tray', async () => {
    const { finish, rerender, props } = startFormat()
    rerender(<ComposeTray {...props} state="idle" />)
    rerender(<ComposeTray {...props} state="composing" />)
    fireEvent.change(input(), { target: { value: 'x' } })
    await finish('First.')
    expect(input().value).toBe('x')
    expect(screen.queryByRole('status')).toBeNull()
  })
})

it('an Escape for the candidates of an IME keeps the tray open', () => {
  const { props } = renderTray()
  const input = screen.getByRole('textbox', { name: 'Compose input' })
  const press = (extra: object) => {
    fireEvent.keyDown(input, { key: 'Escape', ...extra })
    // React listens to this name, because jsdom has no `AnimationEvent`.
    fireEvent(screen.getByRole('dialog'), new Event('webkitAnimationEnd', { bubbles: true }))
  }
  press({ isComposing: true })
  press({ keyCode: 229 })
  expect(props.onClose).not.toHaveBeenCalled()
  press({})
  expect(props.onClose).toHaveBeenCalled()
})

it('a Cmd+Enter in a composition does not send', () => {
  const { props } = renderTray()
  const input = screen.getByRole('textbox', { name: 'Compose input' })
  fireEvent.change(input, { target: { value: 'ni' } })
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true, isComposing: true })
  expect(props.onConfirm).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
  expect(props.onConfirm).toHaveBeenCalled()
})
