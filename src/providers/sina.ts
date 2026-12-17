import { normalizeEstimateTime } from '../estimate-time.ts'
import type { EstimateProvider, FundEstimate } from './types.ts'

const ESTIMATE_URL = 'https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FdFundService.getEstimateNetworthPic'
const TIMEOUT_MS = 5_000

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function decimal(value: unknown): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim()
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? text : null
}

function parseEstimate(payload: unknown, code: string): FundEstimate | null {
  const result = object(object(payload)?.result)
  if (object(result?.status)?.code !== 0) throw new Error('Sina returned an estimate API error')
  const points = object(result?.data)?.networth
  if (points === null || points === undefined) return null
  if (!Array.isArray(points)) throw new Error('Sina returned invalid estimate points')

  let latest: FundEstimate | null = null
  for (const point of points) {
    const row = object(point)
    if (row?.symbol !== code) continue
    if (typeof row.pre_date !== 'string' || typeof row.min_time !== 'string') continue
    const estimatedAt = normalizeEstimateTime(`${row.pre_date} ${row.min_time}`)
    const estimatedNav = decimal(row.pre_nav)
    if (!estimatedAt || estimatedNav === null || Number(estimatedNav) <= 0) continue
    if (latest && latest.estimatedAt > estimatedAt) continue
    // nav_pct is already a percent. growthrate is a ratio and pre_nav2 uses a different model.
    latest = { estimatedAt, estimatedNav, changePercent: decimal(row.nav_pct) }
  }
  return latest
}

export function createSinaEstimateProvider(fetchUpstream: typeof fetch = fetch): EstimateProvider {
  return {
    source: 'sina-estimate-networth',
    async getEstimate(code) {
      const url = new URL(ESTIMATE_URL)
      url.searchParams.set('symbol', code)
      const response = await fetchUpstream(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`Sina estimate HTTP ${response.status}`)
      return parseEstimate(await response.json(), code)
    },
  }
}
