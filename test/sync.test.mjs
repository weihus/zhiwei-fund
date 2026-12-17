import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { Miniflare } from 'miniflare'
import { digest, open, pairContext, randomKey, seal, snapshotContext } from '../src/sync/crypto.ts'
import { createSyncHandler } from '../src/sync/index.ts'
import { makeBackup, makeRecovery, openBackup, parseRecovery, readPair, recoveryCode } from '../web/sync/client.ts'
import { BINDING_KEY, JOURNAL_KEY, localBackup, replaceSnapshot } from '../web/sync/storage.ts'
import { loadWatchlist, SCHEMA_VERSION, WATCHLIST_KEY } from '../web/watchlist.ts'

const now = Date.parse('2026-12-16T04:00:00Z')
const saved = {
  schemaVersion: SCHEMA_VERSION,
  groups: [{ id: 'hold', name: '自选' }],
  funds: [{ code: '000001', name: '合成基金 A', type: null, groupId: 'hold' }],
  trades: [
    { id: 'buy', code: '000001', side: 'buy', navDate: '2026-12-15', unitNav: '1.0000', paid: '100', fee: '0', confirmedShares: null },
    { id: 'redeem', code: '000001', side: 'sell', navDate: '2026-12-15', unitNav: '1.0000', shares: '10', fee: '0', confirmedProceeds: null },
  ],
}
let mf, db
before(async () => {
  mf = new Miniflare({ telemetry: { enabled: false }, workers: [{ config: {
    name: 'sync-test', compatibilityDate: '2026-12-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default {fetch() {return new Response(null)}}' } } },
    env: { SYNC_DB: { type: 'd1', id: '8fe29a5a-5c60-4cf8-92ab-468488b21f11' } },
  } }] })
  db = await mf.getD1Database('SYNC_DB')
  const sql = await readFile(new URL('../migrations/0001_sync.sql', import.meta.url), 'utf8')
  await db.batch(sql.trim().split(/(?<=;)\s+(?=CREATE )/).map(value => db.prepare(value)))
})
after(async () => { await mf?.dispose() })

function harness() {
  const messages = []
  const env = { SYNC_DB: db, SYNC_ESCROW_KEY: randomKey(), SYNC_EMAIL_SECRET: randomKey() }
  let time = now
  const handler = createSyncHandler({ now: () => time, mail: async (_env, address, code) => { messages.push({ address, code }) } })
  const ip = randomKey(16)
  async function api(route, body, token) {
    const request = new Request(`https://sync-tests.invalid/api/sync/${route}`, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'CF-Connecting-IP': ip },
    })
    const result = await handler(request, env)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    return { status: result.status, body: await result.json() }
  }
  async function create(data = saved) {
    const { vaultId, dataKey, recoverToken } = makeRecovery()
    const deviceToken = randomKey()
    const result = await api('create', { vaultId, deviceToken, recoverHash: await digest(recoverToken),
      box: await seal(dataKey, snapshotContext(vaultId, 1), data) })
    assert.equal(result.status, 201)
    return { vaultId, dataKey, recoverToken, deviceToken }
  }
  return { api, create, messages, advance: amount => { time += amount } }
}

test('encrypted backup works without a device or network and preserves same-day buy then sell order', async () => {
  const recovery = makeRecovery()
  const restored = parseRecovery(recoveryCode(recovery))
  const backup = await makeBackup(saved, recovery)
  assert.ok(!backup.includes(recovery.dataKey) && !backup.includes(recovery.recoverToken) && !backup.includes('合成基金'))
  assert.deepEqual(await openBackup(backup, restored), saved)
  const changed = JSON.parse(backup)
  changed.box.ct = (changed.box.ct[0] === 'A' ? 'B' : 'A') + changed.box.ct.slice(1)
  await assert.rejects(openBackup(JSON.stringify(changed), restored), /无法解密/)
  await assert.rejects(openBackup(backup, { ...restored, dataKey: randomKey() }), /无法解密/)
  await assert.rejects(openBackup(backup, makeRecovery()), /不是同一账本/)
})

test('device loss recovery, digest-only authorization and racing writes preserve the committed ledger', async () => {
  const { api, create } = harness()
  const original = await create()
  assert.equal((await api('head', {}, await digest(original.deviceToken))).status, 401)
  const recovery = await api('recover', { vaultId: original.vaultId, recoverToken: original.recoverToken })
  assert.equal(recovery.status, 200)
  const restoredToken = recovery.body.deviceToken
  assert.notEqual(restoredToken, original.deviceToken)
  const head = await api('head', {}, restoredToken)
  assert.deepEqual(await open(original.dataKey, snapshotContext(original.vaultId, 1), head.body.box), saved)
  const changes = await Promise.all([2, 2].map(async (version, index) => api('push', { expectedVersion: 1,
    box: await seal(original.dataKey, snapshotContext(original.vaultId, version), { ...saved, source: index }) }, restoredToken)))
  assert.deepEqual(changes.map(item => item.status).sort(), [200, 409])
  const lost = await api('devices/revoke-others', {}, restoredToken)
  assert.equal(lost.status, 200)
  assert.equal((await api('head', {}, original.deviceToken)).status, 401)
  const leaked = await api('head', {}, (await create()).deviceToken)
  await assert.rejects(open(original.dataKey, snapshotContext(original.vaultId, 1), leaked.body.box))
})

test('pairing grants only one device, expires, and encrypted history is bounded without expiring the head', async () => {
  const { api, create, advance } = harness()
  const vault = await create()
  async function invite() {
    const id = randomKey(16), ticket = randomKey(), key = randomKey()
    assert.equal((await api('pair/create', { pairId: id, ticketHash: await digest(ticket),
      box: await seal(key, pairContext(id), { vaultId: vault.vaultId, dataKey: vault.dataKey }) }, vault.deviceToken)).status, 201)
    return { id, ticket, key }
  }
  const pair = await invite()
  const copied = readPair(`https://sync-tests.invalid/#pair=ZP1.${pair.id}.${pair.ticket}.${pair.key}`, 'https://sync-tests.invalid')
  assert.deepEqual(pair, copied)
  assert.throws(() => readPair(`https://elsewhere.invalid/#pair=ZP1.${pair.id}.${pair.ticket}.${pair.key}`, 'https://sync-tests.invalid'))
  const grants = await Promise.all([0, 1].map(() => api('pair/redeem', { pairId: pair.id, ticket: pair.ticket })))
  assert.deepEqual(grants.map(result => result.status).sort(), [200, 401])
  const paired = grants.find(result => result.status === 200).body
  assert.equal((await open(pair.key, pairContext(pair.id), paired.box)).dataKey, vault.dataKey)
  assert.equal((await api('head', {}, paired.deviceToken)).status, 200)
  const expired = await invite()
  advance(300_001)
  assert.equal((await api('pair/redeem', { pairId: expired.id, ticket: expired.ticket })).status, 401)
  for (let n = 2; n <= 13; n++) assert.equal((await api('push', { expectedVersion: n - 1,
    box: await seal(vault.dataKey, snapshotContext(vault.vaultId, n), saved) }, vault.deviceToken)).status, 200)
  const history = await api('history', {}, vault.deviceToken)
  assert.deepEqual(history.body.versions.map(item => item.version), [13,12,11,10,9,8,7,6,5,4,3])
  advance(31 * 86_400_000)
  assert.deepEqual((await api('history', {}, vault.deviceToken)).body.versions.map(item => item.version), [13])
  assert.equal((await api('revision', { version: 3 }, vault.deviceToken)).status, 404)
  assert.equal((await api('head', {}, vault.deviceToken)).body.version, 13)
})

test('optional email enrollment, attempt limit, browser binding, one-use recovery and disabling escrow', async () => {
  const { api, create, messages, advance } = harness()
  const vault = await create()
  assert.equal((await api('head', {}, vault.deviceToken)).body.email, null)
  assert.equal((await api('email/enroll/start', { email: 'not-real@example.invalid', browserToken: randomKey() }, vault.deviceToken)).status, 400)
  const address = 'not-real@example.invalid'
  const enrollBrowser = randomKey()
  const enrollment = await api('email/enroll/start', { email: address, browserToken: enrollBrowser, consent: true }, vault.deviceToken)
  assert.equal(enrollment.status, 202)
  const enrollmentCode = messages.at(-1).code
  const info = { challengeId: enrollment.body.challengeId, browserToken: enrollBrowser, code: enrollmentCode, dataKey: vault.dataKey }
  assert.equal((await api('email/enroll/verify', { ...info, browserToken: randomKey() }, vault.deviceToken)).status, 401)
  assert.equal((await api('email/enroll/verify', info, vault.deviceToken)).status, 200)
  assert.equal((await api('email/enroll/verify', info, vault.deviceToken)).status, 401)
  assert.equal((await api('head', {}, vault.deviceToken)).body.email, 'n***@example.invalid')
  const escrow = await db.prepare('SELECT wrapped FROM sync_email WHERE vault_id = ?').bind(vault.vaultId).first()
  assert.ok(!escrow.wrapped.includes(vault.dataKey) && !(JSON.stringify(escrow)).includes(address))
  const count = messages.length
  assert.equal((await api('email/recover/start', { email: 'unknown@example.invalid', browserToken: randomKey() })).status, 202)
  assert.equal(messages.length, count)
  async function challenge() {
    const browserToken = randomKey()
    const result = await api('email/recover/start', { email: address, browserToken })
    assert.equal(result.status, 202)
    return { challengeId: result.body.challengeId, browserToken, code: messages.at(-1).code }
  }
  const blocked = await challenge()
  for (let i = 0; i < 5; i++) assert.equal((await api('email/recover/verify', { ...blocked, code: blocked.code === '000000' ? '000001' : '000000' })).status, 401)
  assert.equal((await api('email/recover/verify', blocked)).status, 401)
  const valid = await challenge()
  const grants = await Promise.all([0, 1].map(() => api('email/recover/verify', valid)))
  assert.deepEqual(grants.map(result => result.status).sort(), [200, 401])
  const creds = grants.find(result => result.status === 200).body
  assert.equal(creds.dataKey, vault.dataKey)
  assert.equal((await api('head', {}, creds.deviceToken)).status, 200)
  const expiring = await challenge()
  advance(600_001)
  assert.equal((await api('email/recover/verify', expiring)).status, 401)
  assert.equal((await api('email/disable', {}, vault.deviceToken)).status, 200)
  const absent = await db.prepare('SELECT wrapped FROM sync_email WHERE vault_id = ?').bind(vault.vaultId).first()
  assert.equal(absent, null)
  assert.equal((await api('head', {}, vault.deviceToken)).body.email, null)
})

test('replacement backs up current local data, rejects a stale preview and preserves data if backup storage fails', () => {
  const original = JSON.stringify(saved)
  const state = new Map([[WATCHLIST_KEY, original]])
  let fail = false
  const storage = {
    getItem: key => state.get(key) ?? null,
    setItem(key, value) { if (fail && key.includes('sync-backup')) throw new Error('quota'); state.set(key, value) },
    removeItem: key => state.delete(key),
  }
  const incoming = { ...saved, trades: [] }
  assert.throws(() => replaceSnapshot(storage, '{}', null, incoming, null, true), /本机账本/)
  fail = true
  assert.throws(() => replaceSnapshot(storage, original, null, incoming, null, true), /quota/)
  assert.equal(state.get(WATCHLIST_KEY), original)
  fail = false
  replaceSnapshot(storage, original, null, incoming, null, true)
  assert.deepEqual(loadWatchlist(storage), incoming)
  assert.equal(localBackup(storage), original)
  assert.equal(state.has(BINDING_KEY), false)
  assert.equal(state.has(JOURNAL_KEY), false)
})
