const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

export function beijingDay(epochMs: number): string {
  return new Date(epochMs + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

export function normalizeEstimateTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parts = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d))?(?:\.\d{1,3})?(?:\+08:00)?$/.exec(value.trim())
  if (!parts) return null
  const [, day, minute, second = '00'] = parts
  const at = `${day}T${minute}:${second}+08:00`
  const epochMs = Date.parse(at)
  return Number.isFinite(epochMs) && beijingDay(epochMs) === day ? at : null
}
