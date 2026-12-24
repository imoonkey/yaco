/** What the model chains of the formatter and of the inline suggestions share. */

/** The models in a comma-separated env var, or null when it has none. */
export function parseModelEnv(value: string | undefined): string[] | null {
  const models = (value ?? '').split(',').map((m) => m.trim()).filter(Boolean)
  return models.length > 0 ? models : null
}

/** Run reasoning models with reasoning off/minimal and hidden, so that it never gets into
 *  the output or uses up the `max_tokens` budget. */
export function reasoningParams(model: string): Record<string, string> {
  if (model.includes('qwen')) return { reasoning_effort: 'none', reasoning_format: 'hidden' }
  if (model.includes('gpt-oss')) return { reasoning_effort: 'low', reasoning_format: 'hidden' }
  return {}
}

/** Strip <think>...</think> blocks that some models (e.g. Qwen3) emit. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
}
