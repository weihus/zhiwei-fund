import assert from 'node:assert/strict'
import test from 'node:test'
import { backupContext, digest, seal } from '../src/sync/crypto.ts'
import { createOpeningHolding, createTrade, formatMoney, formatShares, isPendingNavTrade, position, settleTrades } from '../web/ledger.ts'
import { makeBackup, makeRecovery, openBackup } from '../web/sync/client.ts'
import { fingerprintLedger, matchesBase } from '../web/sync/fingerprint.ts'
import { addFund, emptyWatchlist, loadWatchlist, recordTrade, removeTrade, SCHEMA_VERSION, WATCHLIST_KEY } from '../web/watchlist.ts'

const code = '000001'
const date = '2026-12-16'
const today = Date.parse('2026-12-17T04:00:00Z')
const asset = { code, name: '测试基金', type: '混合型' }
const list = () => addFund(emptyWatchlist(), asset, null)
const opening = () => createOpeningHolding(code, '1000', { cost: '1200' }, today)
const nav = navDate => ({ kind: 'nav', total: 1, items: [{ date: navDate, unitNav: '1.3500' }] })

function memory(raw) {
  const values = new Map([[WATCHLIST_KEY, raw]])
  const writes = []
  return {
    writes,
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { writes.push([key, value]); values.set(key, value) },
  }
}

test('the entered opening balance is immediately available and does not require a NAV for the entry day', () => {
  const trade = opening()
  assert.equal(trade.side, 'opening')
  assert.equal(trade.recordedAt, '2026-12-17T04:00:00.000Z')
  assert.equal('navDate' in trade, false)
  assert.equal(isPendingNavTrade(trade), false)
  const trades = [trade]
  const result = position(trades, nav(date))
  assert.equal(result.pending, 0)
  assert.equal(formatShares(result.available), '1,000')
  assert.equal(formatMoney(result.paid), '¥1,200.00')
  assert.equal(formatMoney(result.marketValue), '¥1,350.00')
  assert.equal(formatMoney(result.profit, true), '+¥150.00')
  assert.equal(position(trades).profit, null)
  assert.equal(settleTrades(trades, [{ code, navDate: '2026-12-17', unitNav: '2.00' }]), trades)
})

test('the opening balance is unique and subsequent pending redemptions reserve its available shares', () => {
  const entry = opening()
  const withOpening = recordTrade(list(), entry)
  assert.throws(() => recordTrade(withOpening, opening()), /已有记账记录/)
  const buy = createTrade({ code, side: 'buy', navDate: date, fee: '0', paid: '135.00', confirmedShares: null })
  assert.throws(() => recordTrade(recordTrade(list(), buy), opening()), /已有记账记录/)
  const sale = shares => createTrade({ code, side: 'sell', navDate: '2026-12-17', fee: '0', shares, confirmedProceeds: null })
  assert.throws(() => recordTrade(withOpening, sale('1000.0001')), /份额不足/)
  const reserved = recordTrade(withOpening, sale('100'))
  assert.equal(formatShares(position(reserved.trades).available), '900')
  assert.throws(() => removeTrade(reserved, entry.id), /已有赎回/)
  const settled = settleTrades([...reserved.trades, buy], [{ code, navDate: '2026-12-17', unitNav: '1.35' }, { code, navDate: date, unitNav: '1.35' }])
  const result = position(settled, nav('2026-12-17'))
  assert.equal(formatShares(result.shares), '1,000')
  assert.equal(formatMoney(result.paid), '¥1,335.00')
  assert.equal(formatMoney(result.proceeds), '¥135.00')
  assert.equal(formatMoney(result.profit, true), '+¥150.00')
  assert.throws(() => createOpeningHolding(code, '0', { cost: '1200' }, today), /份额/)
  assert.throws(() => createOpeningHolding(code, '1000', { cost: '1.234' }, today), /总成本/)
})

test('schema v2 migration backs up the exact input, preserves all trades, and recognizes the old sync base', async () => {
  const original = { ...list(), schemaVersion: 2, trades: [createTrade({ code, side: 'buy', navDate: date, fee: '0', paid: '500.50', confirmedShares: null })] }
  const raw = JSON.stringify(original, null, 2)
  const storage = memory(raw)
  const migrated = loadWatchlist(storage)
  assert.equal(migrated.schemaVersion, SCHEMA_VERSION)
  assert.deepEqual(migrated.trades, original.trades)
  assert.match(storage.writes[0][0], /:backup:v2:/)
  assert.equal(storage.writes[0][1], raw)
  assert.equal(storage.writes[1][0], WATCHLIST_KEY)
  assert.equal(matchesBase(await fingerprintLedger(migrated), await digest(JSON.stringify(original))), true)
  const oldEmpty = { ...list(), schemaVersion: 2 }
  assert.equal(matchesBase(await fingerprintLedger(recordTrade(list(), opening())), await digest(JSON.stringify(oldEmpty))), false)
})

test('older encrypted backups open without losing data and newer backups retain the opening record', async () => {
  const creds = makeRecovery()
  const old = { ...list(), schemaVersion: 2 }
  const oldBox = await seal(creds.dataKey, backupContext(creds.vaultId), old)
  const oldFile = JSON.stringify({ format: 'zhiwei-backup', v: 1, vaultId: creds.vaultId, box: oldBox })
  assert.deepEqual(await openBackup(oldFile, creds), list())
  const updated = recordTrade(list(), opening())
  assert.deepEqual(await openBackup(await makeBackup(updated, creds), creds), updated)
})
