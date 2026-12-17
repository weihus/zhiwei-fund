import { beijingDay } from '../src/estimate-time.ts'
import type { FundEstimateResult, NavHistory } from '../src/providers/types.ts'

export type AvailableEstimate = Extract<FundEstimateResult, { status: 'available' }>
export interface FundQuote {
  nav: NavHistory | null
  estimate: AvailableEstimate | null
  state: 'loading' | 'ready' | 'failed'
}

export type Quotes = Readonly<Record<string, FundQuote | undefined>>
export type SortMode = 'custom' | 'estimate-desc' | 'estimate-asc' | 'nav-desc' | 'nav-asc'

export function orderByChange<T extends { code: string }>(funds: T[], quotes: Quotes, mode: SortMode, today = beijingDay(Date.now())): T[] {
  if (mode === 'custom') return funds
  const useEstimate = mode.startsWith('estimate-')
  const direction = mode.endsWith('-asc') ? 1 : -1
  function score(code: string): number | null {
    const quote = quotes[code]
    const nav = quote?.nav
    const estimate = quote?.estimate?.estimate
    const string = useEstimate
      ? (estimate?.estimatedAt.slice(0, 10) === today ? estimate.changePercent : null)
      : nav?.kind === 'nav' ? nav.items[0]?.changePercent : null
    if (string === null || string === undefined || string.trim() === '') return null
    const value = Number(string)
    return Number.isFinite(value) ? value : null
  }
  return funds.map(fund => ({ fund, value: score(fund.code) })).sort((a, b) => {
    if (a.value === null) return b.value === null ? 0 : 1
    if (b.value === null) return -1
    return direction * (a.value - b.value)
  }).map(({ fund }) => fund)
}
