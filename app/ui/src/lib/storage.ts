/** Write to localStorage. False when the browser refuses it, as with full storage. */
export function store(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch (e) {
    console.warn(`[storage] cannot save ${key}:`, e)
    return false
  }
}
