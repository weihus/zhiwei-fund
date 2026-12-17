import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../src/sync/crypto.ts'
import { createOpeningHolding, createTrade, editOpeningHolding, formatMoney, formatRate, formatUnitCost, portfolio, position } from '../web/ledger.ts'
import { makeBackup, makeRecovery, openBackup } from '../web/sync/client.ts'
import { fingerprintLedger, matchesBase } from '../web/sync/fingerprint.ts'
import { addFund, emptyWatchlist, loadWatchlist, recordTrade, SCHEMA_VERSION, updateOpeningHolding, WATCHLIST_KEY } from '../web/watchlist.ts'

const code = '000001'
const now = Date.parse('2026-12-17T04:00:00Z')
const nav = unitNav => ({ kind: 'nav', items: [{ date: '2026-12-17', unitNav }], total: 1 })
const buy = (date, paid, shares) => ({ ...createTrade({ code, side: 'buy', navDate: date, paid, fee: '0', confirmedShares: shares }), unitNav: '1.00' })
const sell = (shares, proceeds) => ({ ...createTrade({ code, side: 'sell', navDate: '2026-12-17', shares, confirmedProceeds: proceeds, fee: '0' }), unitNav: '2.00' })
const withFund = () => addFund(emptyWatchlist(), { code, name: '合成基金', type: '混合型' }, null)
const atUnitCost = () => createOpeningHolding(code, '1000', { unitCost: '1.2345' }, now)

function saleExample() {
  const trades = [buy('2026-12-16', '180', '100'), sell('50', '99'), buy('2026-12-15', '120', '100')]
  return position(trades, nav('2.00'))
}

test('four-decimal unit cost is stored and used before rounding the holding gain and rate', () => {
  const trade = atUnitCost()
  const gain = position([trade], nav('1.35'))
  assert.equal(trade.unitCost, '1.2345')
  assert.equal(formatUnitCost(gain.unitCost), '¥1.2345')
  assert.equal(formatMoney(gain.holdingCost), '¥1,234.50')
  assert.equal(formatMoney(gain.holdingProfit, true), '+¥115.50')
  assert.equal(formatRate(gain.holdingRate), '+9.36%')
  const loss = position([trade], nav('1.10'))
  assert.equal(formatMoney(loss.holdingProfit, true), '−¥134.50')
  assert.equal(formatRate(loss.holdingRate), '−10.90%')
  assert.throws(() => createOpeningHolding(code, '1000', { unitCost: '1.23451' }, now), /最多四位/)
  const small = position([createOpeningHolding(code, '0.0001', { unitCost: '1.0001' }, now)], nav('2.0002'))
  assert.equal(formatMoney(small.holdingProfit), '¥0.00')
  assert.equal(formatRate(small.holdingRate), '+100.00%')
})

test('a sale removes weighted-average cost, not its proceeds, and leaves realized gains out of the holding gain', () => {
  const result = saleExample()
  assert.equal(formatUnitCost(result.unitCost), '¥1.5000')
  assert.equal(formatMoney(result.holdingCost), '¥225.00')
  assert.equal(formatMoney(result.marketValue), '¥300.00')
  assert.equal(formatMoney(result.holdingProfit, true), '+¥75.00')
  assert.equal(formatRate(result.holdingRate), '+33.33%')
  assert.equal(formatMoney(result.profit, true), '+¥99.00')
  const closed = position([buy('2026-12-15', '120', '100'), sell('100', '199')])
  assert.equal(closed.holdingCost, 0n)
  assert.equal(closed.holdingProfit, 0n)
  assert.equal(closed.holdingRate, null)
  assert.equal(formatMoney(closed.profit, true), '+¥79.00')
})

test('portfolio gain rate is weighted by remaining cost and requires current valuations', () => {
  const first = position([atUnitCost()], nav('1.35'))
  const second = saleExample()
  const total = portfolio([first, second])
  assert.equal(formatMoney(total.holdingCost), '¥1,459.50')
  assert.equal(formatMoney(total.holdingProfit, true), '+¥190.50')
  assert.equal(formatRate(total.holdingRate), '+13.05%')
  assert.equal(portfolio([second, position([atUnitCost()])]).holdingProfit, null)
  assert.equal(portfolio([second, position([atUnitCost()])]).holdingRate, null)
})

test('editing an opening balance preserves its ID and date and cannot invalidate an existing sale', () => {
  const original = createOpeningHolding(code, '1000', { cost: '1200.00' }, now)
  const state = recordTrade(recordTrade(withFund(), original), sell('600', '1100'))
  assert.throws(() => updateOpeningHolding(state, original, editOpeningHolding(original, '500', { unitCost: '1.2345' })), /超过持有份额/)
  const changed = editOpeningHolding(original, '1000', { unitCost: '1.2345' })
  const updated = updateOpeningHolding(state, original, changed)
  assert.equal(updated.trades.length, state.trades.length)
  assert.equal(updated.trades[0].id, original.id)
  assert.equal(updated.trades[0].recordedAt, original.recordedAt)
  assert.equal(updated.trades[0].cost, undefined)
  assert.equal(formatMoney(position(updated.trades, nav('2.0')).holdingCost), '¥493.80')
  assert.throws(() => updateOpeningHolding(updated, original, changed), /别处修改/)
})

test('v3 opening records are backed up and retain their old sync fingerprint until actually edited', async () => {
  const opening = createOpeningHolding(code, '1000', { cost: '1200.00' }, now)
  const original = { ...recordTrade(withFund(), opening), schemaVersion: 3 }
  const raw = JSON.stringify(original, null, 2)
  const data = new Map([[WATCHLIST_KEY, raw]])
  const writes = []
  const migrated = loadWatchlist({ getItem: key => data.get(key) ?? null, setItem(key, value) { writes.push([key, value]); data.set(key, value) } })
  assert.equal(migrated.schemaVersion, SCHEMA_VERSION)
  assert.deepEqual(migrated.trades, original.trades)
  assert.match(writes[0][0], /:backup:v3:/)
  assert.equal(writes[0][1], raw)
  const oldHash = await digest(JSON.stringify(original))
  assert.equal(matchesBase(await fingerprintLedger(migrated), oldHash), true)
  const updated = updateOpeningHolding(migrated, opening, editOpeningHolding(opening, '1000', { unitCost: '1.2345' }))
  assert.equal(matchesBase(await fingerprintLedger(updated), oldHash), false)
  const recovery = makeRecovery()
  const restored = await openBackup(await makeBackup(updated, recovery), recovery)
  assert.deepEqual(restored, updated)
  assert.equal(formatUnitCost(position(restored.trades).unitCost), '¥1.2345')
})
