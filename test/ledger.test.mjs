import assert from 'node:assert/strict'
import test from 'node:test'
import { createTrade, formatMoney, formatShares, portfolio, position, settleAmounts, settleTrades, validInventory } from '../web/ledger.ts'
import { addFund, loadWatchlist, recordTrade, removeFund, removeTrade } from '../web/watchlist.ts'
import { orderByChange } from '../web/order.ts'

const code = '000001'
const buyDay = '2026-12-14'
const sellDay = '2026-12-15'
const buy = () => createTrade({ code, side: 'buy', navDate: buyDay, paid: '1000', fee: '1.25', confirmedShares: null })
const sell = (shares = '100') => createTrade({ code, side: 'sell', navDate: sellDay, shares, fee: '0.75', confirmedProceeds: null })
const buyQuote = { code, navDate: buyDay, unitNav: '1.2500' }
const sellQuote = { code, navDate: sellDay, unitNav: '1.5000' }
const latest = { kind: 'nav', total: 1, items: [{ date: sellDay, unitNav: '1.5000', accumulatedNav: null, changePercent: '1.46' }] }

test('only the exact official NAV day settles a trade, then sale proceeds and remaining market value give total profit', () => {
  const pending = [buy()]
  assert.equal(position(pending, latest).pending, 1)
  assert.equal(position(pending, latest).paid, 0n)
  assert.equal(settleTrades(pending, [sellQuote]), pending)
  const purchased = settleTrades(pending, [buyQuote])
  assert.equal(formatShares(position(purchased, latest).shares), '799')
  assert.equal(settleTrades(purchased, [buyQuote]), purchased)
  const reserved = [...purchased, sell()]
  assert.equal(formatShares(position(reserved, latest).available), '699')
  assert.equal(formatShares(position(reserved, latest).shares), '799')
  assert.equal(position(reserved, latest).proceeds, 0n)
  const result = position(settleTrades(reserved, [sellQuote]), latest)
  assert.equal(result.pending, 0)
  assert.equal(formatShares(result.shares), '699')
  assert.equal(formatMoney(result.paid), '¥1,000.00')
  assert.equal(formatMoney(result.proceeds), '¥149.25')
  assert.equal(formatMoney(result.marketValue), '¥1,048.50')
  assert.equal(formatMoney(result.profit, true), '+¥197.75')
  assert.equal(portfolio([result, position(purchased)]).profit, null)
  assert.equal(position(settleTrades(reserved, [sellQuote]), { ...latest, items: [{ ...latest.items[0], date: buyDay }] }).marketValue, null)
})

test('ledger respects actual receipt overrides and the settled profit of a fully redeemed holding', () => {
  const opening = { ...buy(), confirmedShares: '799.0042', unitNav: '1.25' }
  const closing = { ...sell('799.0042'), confirmedProceeds: '1197.25', unitNav: '1.50' }
  assert.equal(formatShares(settleAmounts(opening).shares), '799.0042')
  const result = position([opening, closing])
  assert.equal(result.shares, 0n)
  assert.equal(formatMoney(result.profit, true), '+¥197.25')
})

test('pending sales reserve inventory and deleting trades cannot silently corrupt later redemptions', () => {
  const opening = { ...buy(), unitNav: '1.25' }
  const data = addFund(loadWatchlist({ getItem: () => null }), { code, name: '华夏成长混合', type: null }, null)
  assert.throws(() => recordTrade(data, sell()), /可赎回份额不足/)
  const withPurchase = recordTrade(data, opening)
  const booked = recordTrade(withPurchase, sell('700'))
  assert.throws(() => recordTrade(booked, sell('100')), /可赎回份额不足/)
  assert.equal(validInventory([opening, { ...sell(), navDate: '2026-12-13' }]), false)
  assert.throws(() => removeTrade(booked, opening.id), /已有赎回/)
  assert.throws(() => removeFund(booked, code), /还有记账记录/)
  assert.throws(() => createTrade({ ...buy(), paid: '1.00', fee: '2.00' }), /实付金额/)
})

test('sorting compares only the selected return type, keeps missing data last, and leaves default order alone', () => {
  const funds = ['a', 'b', 'c', 'd'].map(code => ({ code }))
  const quote = (estimated, at, published) => ({
    nav: published === undefined ? null : { kind: 'nav', items: [{ changePercent: published }] },
    estimate: estimated === undefined ? null : { estimate: { estimatedAt: at, changePercent: estimated } },
  })
  const quotes = {
    a: quote('-1.30', `${sellDay}T10:00:00+08:00`, '9.23'),
    b: quote('3.24', `${sellDay}T10:00:00+08:00`, '-2.23'),
    c: quote('8.14', `${buyDay}T10:00:00+08:00`, '3.05'),
    d: quote(undefined, '', undefined),
  }
  const codes = mode => orderByChange(funds, quotes, mode, sellDay).map(fund => fund.code)
  assert.deepEqual(codes('estimate-desc'), ['b', 'a', 'c', 'd'])
  assert.deepEqual(codes('estimate-asc'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(codes('nav-desc'), ['a', 'c', 'b', 'd'])
  assert.deepEqual(codes('nav-asc'), ['b', 'c', 'a', 'd'])
  assert.deepEqual(codes('custom'), ['a', 'b', 'c', 'd'])
})
