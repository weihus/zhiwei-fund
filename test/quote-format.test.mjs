import assert from 'node:assert/strict'
import test from 'node:test'
import { orderByChange } from '../web/order.ts'
import { roundEstimateChange } from '../web/quote-format.ts'

test('today’s estimate change consistently displays two decimal places', () => {
  const cases = [
    ['0.8325', '0.83'], ['-2.2', '-2.20'], ['+1.005', '1.01'],
    ['-1.005', '-1.01'], ['9.999', '10.00'], ['-0.0049', '0.00'],
    ['0', '0.00'], [null, null],
  ]
  for (const [input, expected] of cases) assert.equal(roundEstimateChange(input), expected)
})

test('sorting still distinguishes estimates that round to the same displayed value', () => {
  const day = '2026-12-17'
  const quote = changePercent => ({ estimate: { estimate: { estimatedAt: `${day}T11:30:00+08:00`, changePercent } } })
  const quotes = { a: quote('0.8325'), b: quote('0.8349') }
  assert.equal(roundEstimateChange('0.8325'), roundEstimateChange('0.8349'))
  const ordered = orderByChange([{ code: 'a' }, { code: 'b' }], quotes, 'estimate-desc', day)
  assert.deepEqual(ordered.map(fund => fund.code), ['b', 'a'])
})
