import type { FundEstimateResult, FundSummary, NavHistory } from '../src/providers/types.ts'

async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/funds/${path}`, { signal })
  if (!response.ok) throw new Error(`基金接口返回 HTTP ${response.status}`)
  return response.json() as Promise<T>
}

export async function searchFunds(query: string, signal: AbortSignal): Promise<FundSummary[]> {
  const params = new URLSearchParams({ q: query })
  return (await getJson<{ items: FundSummary[] }>(`search?${params}`, signal)).items
}

export function getLatestNav(code: string, signal: AbortSignal): Promise<NavHistory> {
  return getJson<NavHistory>(`${code}/nav?pageSize=1`, signal)
}

export async function getLatestEstimate(code: string, signal: AbortSignal) {
  const result = await getJson<FundEstimateResult>(`${code}/estimate`, signal)
  return result.status === 'available' ? result : null
}

export async function getNavAtDate(code: string, date: string, signal: AbortSignal): Promise<string | null> {
  const params = new URLSearchParams({ pageSize: '1', startDate: date, endDate: date })
  const nav = await getJson<NavHistory>(`${code}/nav?${params}`, signal)
  if (nav.kind !== 'nav' || nav.items[0]?.date !== date) return null
  return nav.items[0].unitNav
}
