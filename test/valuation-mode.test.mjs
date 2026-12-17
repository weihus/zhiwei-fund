import assert from 'node:assert/strict'
import test from 'node:test'
import { createOpeningHolding, createTrade, formatMoney, formatRate, portfolio, position } from '../web/ledger.ts'

const today = '2026-12-17'
const recordedAt = Date.parse(`${today}T04:00:00Z`)
const opening = createOpeningHolding('006105', '1000', { unitCost: '1.4000' }, recordedAt)
const nav = { kind: 'nav', total: 1, items: [{ date: '2026-12-15', unitNav: '1.4650' }] }
const estimate = { estimatedAt: `${today}T14:30:00+08:00`, estimatedNav: '1.4680', changePercent: null }

test('switching between estimated and published NAV changes valuation, gain and rate using the same price', () => {
  const intraday = position([opening], nav, { mode: 'estimate', estimate, today })
  const official = position([opening], nav, { mode: 'published', estimate, today })
  assert.equal(intraday.valuation.source, 'estimate')
  assert.equal(intraday.valuation.unitNav, '1.4680')
  assert.equal(official.valuation.source, 'published')
  assert.equal(official.valuation.unitNav, '1.4650')
  assert.deepEqual([intraday, official].map(row => formatMoney(row.marketValue)), ['¥1,468.00', '¥1,465.00'])
  assert.deepEqual([intraday, official].map(row => formatMoney(row.holdingProfit, true)), ['+¥68.00', '+¥65.00'])
  assert.deepEqual([intraday, official].map(row => formatRate(row.holdingRate)), ['+4.86%', '+4.64%'])
  assert.equal(intraday.holdingCost, official.holdingCost)
})

test('the combined total counts confirmed holdings by quote source and refuses partial valuations', () => {
  const intraday = position([opening], nav, { mode: 'estimate', estimate, today })
  const fallback = position([opening], nav, { mode: 'estimate', today, estimate: { ...estimate, estimatedAt: '2026-12-16T15:00:00+08:00' } })
  const empty = position([], nav, { mode: 'estimate', estimate, today })
  assert.equal(fallback.valuation.source, 'published')
  assert.deepEqual(portfolio([intraday, fallback, empty]).pricing, { estimate: 1, published: 1, missing: 0 })
  assert.equal(formatMoney(portfolio([intraday, fallback]).marketValue), '¥2,933.00')
  const missing = position([opening], null, { mode: 'estimate', today })
  const partial = portfolio([intraday, missing])
  assert.deepEqual(partial.pricing, { estimate: 1, published: 0, missing: 1 })
  assert.equal(partial.marketValue, null)
  assert.equal(partial.holdingRate, null)
})

test('an estimate can value existing shares but never settles a pending trade', () => {
  const pending = createTrade({ code: opening.code, navDate: today, side: 'buy', paid: '100', fee: '0', confirmedShares: null })
  const result = position([opening, pending], null, { mode: 'estimate', estimate, today })
  assert.equal(result.pending, 1)
  assert.equal(result.shares, 10_000_000n)
  assert.equal(formatMoney(result.marketValue), '¥1,468.00')
})
