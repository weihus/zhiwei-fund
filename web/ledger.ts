import type { NavHistory } from '../src/providers/types.ts'

const SHARE_SCALE = 10_000n
const ledgerNumber = new Intl.NumberFormat('zh-CN')

export class LedgerError extends Error {}

export type TradeDraft = {
  code: string
  navDate: string
  fee: string
} & (
  | { side: 'buy'; paid: string; confirmedShares: string | null }
  | { side: 'sell'; shares: string; confirmedProceeds: string | null }
)

export type NavTrade = TradeDraft & { id: string; unitNav: string | null }
export type OpeningHolding = { id: string; code: string; side: 'opening'; shares: string; cost: string; recordedAt: string }
export type Trade = NavTrade | OpeningHolding
export type TradeNav = { code: string; navDate: string; unitNav: string }

export function isPendingNavTrade(trade: Trade): trade is NavTrade & { unitNav: null } {
  return trade.side !== 'opening' && trade.unitNav === null
}

type Decimal = { numerator: bigint; scale: bigint }

function decimal(value: unknown, digits = 8): Decimal | null {
  if (typeof value !== 'string') return null
  const parts = /^(\d{1,12})(?:\.(\d+))?$/.exec(value.trim())
  if (!parts) return null
  const fraction = parts[2] ?? ''
  if (fraction.length > digits) return null
  return { numerator: BigInt(parts[1] + fraction), scale: 10n ** BigInt(fraction.length) }
}

function fixed(value: unknown, digits: number): bigint | null {
  const parsed = decimal(value, digits)
  return parsed ? parsed.numerator * 10n ** BigInt(digits) / parsed.scale : null
}

function round(n: bigint, d: bigint): bigint {
  return (n + d / 2n) / d
}

export function validNav(value: unknown): value is string {
  return (decimal(value)?.numerator ?? 0n) > 0n
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function supportsLedger(fund: { name: string; type: string | null }, nav?: NavHistory | null): boolean {
  return nav?.kind !== 'money-market-yield' && !fund.type?.startsWith('货币') &&
    !/美元|港元|港币|欧元|日元|英镑|澳元|外币/.test(fund.name)
}

function validateInput(input: TradeDraft): void {
  if (!/^\d{6}$/.test(input.code) || !validDate(input.navDate)) throw new LedgerError('请选择有效的确认净值日。')
  const fee = fixed(input.fee, 2)
  if (fee === null) throw new LedgerError('手续费需要是非负金额，最多两位小数。')
  if (input.side === 'buy') {
    const paid = fixed(input.paid, 2)
    if (paid === null || paid <= fee) throw new LedgerError('实付金额需大于手续费，最多两位小数。')
    if (input.confirmedShares !== null && (fixed(input.confirmedShares, 4) ?? 0n) <= 0n) {
      throw new LedgerError('确认份额需大于零，最多四位小数。')
    }
  } else {
    if ((fixed(input.shares, 4) ?? 0n) <= 0n) throw new LedgerError('赎回份额需大于零，最多四位小数。')
    if (input.confirmedProceeds !== null && fixed(input.confirmedProceeds, 2) === null) {
      throw new LedgerError('实际到账需是非负金额，最多两位小数。')
    }
  }
}

function openingAmounts(value: Pick<OpeningHolding, 'shares' | 'cost'>): TradeAmounts | null {
  const shares = fixed(value.shares, 4)
  const cost = fixed(value.cost, 2)
  return shares === null || shares === 0n || cost === null ? null : { shares, paid: cost, proceeds: 0n }
}

export function isTrade(value: unknown): value is Trade {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !row.id || typeof row.code !== 'string' || !/^\d{6}$/.test(row.code)) return false
  if (row.side === 'opening') {
    if (typeof row.shares !== 'string' || typeof row.cost !== 'string' || typeof row.recordedAt !== 'string') return false
    const at = new Date(row.recordedAt)
    return Number.isFinite(at.getTime()) && at.toISOString() === row.recordedAt &&
      openingAmounts({ shares: row.shares, cost: row.cost }) !== null
  }
  if (!validDate(row.navDate) || typeof row.fee !== 'string' || !(row.unitNav === null || validNav(row.unitNav))) return false
  if (row.side === 'buy') {
    if (typeof row.paid !== 'string' || !(row.confirmedShares === null || typeof row.confirmedShares === 'string')) return false
  } else if (row.side === 'sell') {
    if (typeof row.shares !== 'string' || !(row.confirmedProceeds === null || typeof row.confirmedProceeds === 'string')) return false
  } else return false
  const trade = value as NavTrade
  try {
    validateInput(trade)
    return trade.unitNav === null || settleAmounts(trade) !== null
  } catch {
    return false
  }
}

function tradeId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(36)).join('-')
}

export function createTrade(draft: TradeDraft): NavTrade {
  validateInput(draft)
  return { ...draft, id: tradeId(), unitNav: null }
}

export function createOpeningHolding(code: string, shares: string, cost: string, now = Date.now()): OpeningHolding {
  if (!/^\d{6}$/.test(code)) throw new LedgerError('基金代码无效。')
  if ((fixed(shares, 4) ?? 0n) <= 0n) throw new LedgerError('持有份额需大于零，最多四位小数。')
  if (fixed(cost, 2) === null) throw new LedgerError('持仓总成本需是非负金额，最多两位小数。')
  return { id: tradeId(), code, side: 'opening', shares: shares.trim(), cost: cost.trim(), recordedAt: new Date(now).toISOString() }
}

type TradeAmounts = { shares: bigint; paid: bigint; proceeds: bigint }

export function settleAmounts(trade: Trade): TradeAmounts | null {
  if (trade.side === 'opening') return openingAmounts(trade)
  const nav = decimal(trade.unitNav)
  const fee = fixed(trade.fee, 2)
  if (!nav || nav.numerator === 0n || fee === null) return null
  if (trade.side === 'buy') {
    const paid = fixed(trade.paid, 2)
    if (paid === null || paid <= fee) return null
    const shares = trade.confirmedShares === null
      ? round((paid - fee) * SHARE_SCALE * nav.scale, 100n * nav.numerator)
      : fixed(trade.confirmedShares, 4)
    return shares === null || shares === 0n ? null : { shares, paid, proceeds: 0n }
  }
  const shares = fixed(trade.shares, 4)
  if (shares === null || shares === 0n) return null
  const gross = round(shares * nav.numerator * 100n, SHARE_SCALE * nav.scale)
  const proceeds = trade.confirmedProceeds === null ? gross - fee : fixed(trade.confirmedProceeds, 2)
  return proceeds === null || proceeds < 0n ? null : { shares, paid: 0n, proceeds }
}

export function validInventory(trades: readonly Trade[]): boolean {
  const available = new Map<string, bigint>()
  const dated: NavTrade[] = []
  const seen = new Set<string>()
  for (const trade of trades) {
    if (trade.side === 'opening') {
      const amounts = openingAmounts(trade)
      if (!amounts || seen.has(trade.code)) return false
      available.set(trade.code, amounts.shares)
    } else dated.push(trade)
    seen.add(trade.code)
  }
  for (const trade of dated.sort((a, b) => a.navDate.localeCompare(b.navDate))) {
    const previous = available.get(trade.code) ?? 0n
    const next = trade.side === 'buy' ? previous + (settleAmounts(trade)?.shares ?? 0n)
      : previous - (fixed(trade.shares, 4) ?? 0n)
    if (next < 0n) return false
    available.set(trade.code, next)
  }
  return true
}

export function settleTrades(trades: Trade[], values: readonly TradeNav[]): Trade[] {
  const byDate = new Map(values.map(value => [`${value.code}:${value.navDate}`, value.unitNav]))
  let changed = false
  const updated = trades.map(trade => {
    if (!isPendingNavTrade(trade)) return trade
    const unitNav = byDate.get(`${trade.code}:${trade.navDate}`)
    if (!validNav(unitNav)) return trade
    const resolved = { ...trade, unitNav }
    if (!settleAmounts(resolved)) return trade
    changed = true
    return resolved
  })
  return changed ? updated : trades
}

export function position(trades: readonly Trade[], nav?: NavHistory | null) {
  let paid = 0n, proceeds = 0n, shares = 0n, reserved = 0n, pending = 0
  for (const trade of trades) {
    const amounts = settleAmounts(trade)
    if (!amounts) {
      pending += 1
      if (trade.side === 'sell') reserved += fixed(trade.shares, 4) ?? 0n
      continue
    }
    paid += amounts.paid
    proceeds += amounts.proceeds
    shares += trade.side === 'sell' ? -amounts.shares : amounts.shares
  }
  const latest = nav?.kind === 'nav' ? nav.items[0] : undefined
  const price = decimal(latest?.unitNav)
  // An opening balance has no confirmation date; only later NAV trades can make the quote stale.
  const navApplies = latest && trades.every(trade => trade.side === 'opening' || trade.unitNav === null || trade.navDate <= latest.date)
  const marketValue = shares === 0n ? 0n : price && price.numerator > 0n && navApplies
    ? round(shares * price.numerator * 100n, SHARE_SCALE * price.scale) : null
  return {
    paid, proceeds, shares, available: shares - reserved, pending, marketValue,
    profit: marketValue === null ? null : marketValue + proceeds - paid,
  }
}

export type Position = ReturnType<typeof position>

export function portfolio(positions: readonly Position[]) {
  const total = { paid: 0n, proceeds: 0n, pending: 0, marketValue: 0n, profit: 0n }
  let incomplete = false
  for (const entry of positions) {
    total.paid += entry.paid
    total.proceeds += entry.proceeds
    total.pending += entry.pending
    if (entry.marketValue === null || entry.profit === null) incomplete = true
    else {
      total.marketValue += entry.marketValue
      total.profit += entry.profit
    }
  }
  return { ...total, marketValue: incomplete ? null : total.marketValue, profit: incomplete ? null : total.profit }
}

export function formatMoney(cents: bigint | null, signed = false): string {
  if (cents === null) return '—'
  const absolute = cents < 0n ? -cents : cents
  const sign = cents < 0n ? '−' : signed && cents > 0n ? '+' : ''
  return `${sign}¥${ledgerNumber.format(absolute / 100n)}.${(absolute % 100n).toString().padStart(2, '0')}`
}

export function formatShares(value: bigint): string {
  const fraction = (value % SHARE_SCALE).toString().padStart(4, '0').replace(/0+$/, '')
  return `${ledgerNumber.format(value / SHARE_SCALE)}${fraction ? `.${fraction}` : ''}`
}
