import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WATCHLIST_KEY, SCHEMA_VERSION, addFund, loadWatchlist, moveFund, removeGroup, reorderFund, saveWatchlist, setGroup,
} from '../web/watchlist.ts'

const fund = { code: '000001', name: '华夏成长混合', type: '混合型-灵活' }

function memory(raw) {
  const values = new Map(raw === undefined ? [] : [[WATCHLIST_KEY, raw]])
  const writes = []
  return {
    writes,
    getItem: key => values.get(key) ?? null,
    setItem(key, value) {
      writes.push([key, value])
      values.set(key, value)
    },
  }
}

test('local watchlist persists groups, unique funds, and removal without losing funds', () => {
  const storage = memory()
  let list = setGroup(loadWatchlist(storage), '指数基金')
  const id = list.groups[0].id
  list = addFund(list, fund, null)
  list = moveFund(list, fund.code, id)
  list = setGroup(list, '核心', id)
  assert.equal(addFund(list, fund, null), list)
  saveWatchlist(storage, list)
  assert.deepEqual(loadWatchlist(storage), {
    schemaVersion: SCHEMA_VERSION,
    groups: [{ id, name: '核心' }],
    funds: [{ ...fund, groupId: id }], trades: [],
  })
  list = removeGroup(list, id)
  saveWatchlist(storage, list)
  assert.deepEqual(loadWatchlist(storage), {
    schemaVersion: SCHEMA_VERSION, groups: [], funds: [{ ...fund, groupId: null }], trades: [],
  })
})

test('migration backs up the unchanged original before it saves the new schema', () => {
  const raw = ` { "schemaVersion": 0, "funds": [${JSON.stringify(fund)}] } `
  const storage = memory(raw)
  const migrated = loadWatchlist(storage)
  assert.equal(storage.writes.length, 2)
  assert.match(storage.writes[0][0], /^zhiwei-fund:watchlist:backup:v0:/)
  assert.equal(storage.writes[0][1], raw)
  assert.equal(storage.writes[1][0], WATCHLIST_KEY)
  assert.deepEqual(migrated, { schemaVersion: SCHEMA_VERSION, groups: [], funds: [{ ...fund, groupId: null }], trades: [] })
  assert.deepEqual(loadWatchlist(storage), migrated)
  assert.equal(storage.writes.length, 2)
})

test('failed backup, failed migration, and newer schemas never overwrite original data', () => {
  const raw = JSON.stringify({ schemaVersion: 0, funds: [fund] })
  const unavailable = memory(raw)
  unavailable.setItem = () => { throw new Error('storage is full') }
  assert.throws(() => loadWatchlist(unavailable), /storage is full/)
  assert.equal(unavailable.getItem(WATCHLIST_KEY), raw)

  const legacyCorrupt = '{"schemaVersion":0,"funds":[{}]}'
  const old = memory(legacyCorrupt)
  assert.throws(() => loadWatchlist(old), /迁移失败/)
  assert.equal(old.getItem(WATCHLIST_KEY), legacyCorrupt)
  assert.deepEqual(old.writes.map(([, value]) => value), [legacyCorrupt])

  for (const invalid of ['{', JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1 })]) {
    const future = memory(invalid)
    assert.throws(() => loadWatchlist(future), /原始数据未改动/)
    assert.equal(future.getItem(WATCHLIST_KEY), invalid)
    assert.deepEqual(future.writes, [])
  }
})


test('opening a v1 watchlist backs it up before adding an empty ledger and preserves default order', () => {
  const other = { code: '110022', name: '易方达消费行业股票', type: '股票型' }
  const raw = JSON.stringify({ schemaVersion: 1, groups: [{ id: 'core', name: '核心' }],
    funds: [{ ...fund, groupId: null }, { ...other, groupId: 'core' }] })
  const storage = memory(raw)
  const list = loadWatchlist(storage)
  assert.match(storage.writes[0][0], /:backup:v1:/)
  assert.equal(storage.writes[0][1], raw)
  assert.equal(storage.writes[1][0], WATCHLIST_KEY)
  assert.deepEqual(list.trades, [])
  assert.deepEqual(list.funds.map(item => item.code), ['000001', '110022'])
  saveWatchlist(storage, reorderFund(list, '110022', '000001'))
  assert.deepEqual(loadWatchlist(storage).funds.map(item => item.code), ['110022', '000001'])
})
