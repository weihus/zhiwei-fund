import { useEffect, useState } from 'react'
import { beijingDay } from '../src/estimate-time.ts'
import { getLatestEstimate, getLatestNav, getNavAtDate } from './api.ts'
import { isPendingNavTrade, validNav } from './ledger.ts'
import type { Trade, TradeNav } from './ledger.ts'
import type { FundQuote, Quotes } from './order.ts'

export const LOADING_QUOTE: FundQuote = { nav: null, estimate: null, state: 'loading' }

async function pool<T>(values: readonly T[], signal: AbortSignal, task: (item: T) => Promise<void>) {
  let index = 0
  async function run() {
    while (!signal.aborted && index < values.length) await task(values[index++])
  }
  await Promise.all(Array.from({ length: Math.min(values.length, 4) }, run))
}

export function useFundQuotes(funds: readonly { code: string }[], refresh: number): Quotes {
  const keys = funds.map(fund => fund.code).sort().join(',')
  const [quotes, setQuotes] = useState<Quotes>({})

  useEffect(() => {
    const codes = keys ? keys.split(',') : []
    const controller = new AbortController()
    const { signal } = controller
    setQuotes(previous => Object.fromEntries(codes.map(code => [code, { ...(previous[code] ?? LOADING_QUOTE), state: 'loading' }])))
    function merge(code: string, change: Partial<FundQuote>) {
      if (!signal.aborted) setQuotes(previous => ({ ...previous, [code]: { ...(previous[code] ?? LOADING_QUOTE), ...change } }))
    }
    // Separate pools: slow optional estimates never delay NAV requests.
    void pool(codes, signal, async code => {
      try { merge(code, { nav: await getLatestNav(code, signal), state: 'ready' }) }
      catch { merge(code, { state: 'failed' }) }
    })
    void pool(codes, signal, async code => {
      try { merge(code, { estimate: await getLatestEstimate(code, signal) }) }
      catch { merge(code, { estimate: null }) }
    })
    return () => controller.abort()
  }, [keys, refresh])
  return quotes
}

export function usePendingNav(trades: readonly Trade[], refresh: number, onData: (nav: TradeNav[]) => void) {
  const today = beijingDay(Date.now())
  const keys = [...new Set(trades.filter(isPendingNavTrade).filter(trade => trade.navDate <= today)
    .map(trade => `${trade.code}:${trade.navDate}`))].sort().join(',')

  useEffect(() => {
    if (!keys) return
    const controller = new AbortController()
    const { signal } = controller
    const values: TradeNav[] = []
    void pool(keys.split(','), signal, async key => {
      const [code, navDate] = key.split(':')
      try {
        const unitNav = await getNavAtDate(code, navDate, signal)
        if (validNav(unitNav)) values.push({ code, navDate, unitNav })
      } catch {
        // Keep pending entries on timeout, offline, or absent official NAV.
      }
    }).then(() => {
      if (!signal.aborted && values.length) onData(values)
    })
    return () => controller.abort()
  }, [keys, refresh, onData])
}
