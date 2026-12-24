export function parseModelEnv(value: string | undefined): string[] | null {
  const models = (value ?? '').split(',').map((m) => m.trim()).filter(Boolean)
  return models.length > 0 ? models : null
}

/** Else the reasoning gets into the output and uses up `max_tokens`. */
export function reasoningParams(model: string): Record<string, string> {
  if (model.includes('qwen')) return { reasoning_effort: 'none', reasoning_format: 'hidden' }
  if (model.includes('gpt-oss')) return { reasoning_effort: 'low', reasoning_format: 'hidden' }
  return {}
}

export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
}
