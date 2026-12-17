import { MAX_BOX, digest, isBox, randomKey } from './crypto.ts'
import { bad, clientAddress, conflict, denied, device, json, limit, rateLimited, readBody, requireKey, SyncHttpError } from './http.ts'
import type { Background, Mailer, SyncEnv } from './http.ts'
import { emailReady, handleRecovery } from './recovery.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const routes = new Set(['create', 'head', 'push', 'history', 'revision', 'pair/create', 'pair/redeem', 'recover',
  'recovery/rotate', 'devices/revoke-others', 'devices/disconnect', 'email/enroll/start', 'email/enroll/verify',
  'email/recover/start', 'email/recover/verify', 'email/disable'])

export function createSyncHandler({ now = Date.now, mail }: { now?: () => number; mail?: Mailer } = {}) {
  return async function sync(request: Request, env: SyncEnv = {}, background?: Background): Promise<Response> {
    const url = new URL(request.url)
    const route = url.pathname.slice('/api/sync/'.length)
    if (route === 'config') {
      if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
      return json({ sync: Boolean(env.SYNC_DB), email: Boolean(env.SYNC_DB) && emailReady(env, mail), maxBox: MAX_BOX })
    }
    if (!routes.has(route)) return json({ error: 'not_found' }, 404)
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
    const origin = request.headers.get('Origin')
    if (origin !== null && origin !== url.origin) return json({ error: 'wrong_origin' }, 403)
    if (!env.SYNC_DB) return json({ error: 'sync_unavailable' }, 503)
    try {
      const db = env.SYNC_DB.withSession('first-primary')
      const time = now()
      const ip = clientAddress(request)
      const body = await readBody(request)
      if (route.startsWith('email/')) return await handleRecovery(route, db, env, request, body, time, background, mail)

      if (route === 'create') {
        const vault = requireKey(body.vaultId, 16)
        const recovery = requireKey(body.recoverHash)
        const hash = await digest(requireKey(body.deviceToken))
        if (!isBox(body.box)) throw bad()
        if (!await limit(db, 'create', ip, time, 60 * MINUTE, 8)) throw rateLimited()
        await db.batch([
          db.prepare('INSERT INTO sync_vaults (id, recover_hash) VALUES (?, ?)').bind(vault, recovery),
          db.prepare('INSERT INTO sync_devices (token_hash, vault_id) VALUES (?, ?)').bind(hash, vault),
          db.prepare('INSERT INTO sync_revisions (vault_id, version, box, created_at) VALUES (?, 1, ?, ?)')
            .bind(vault, JSON.stringify(body.box), time),
        ])
        return json({ version: 1, createdAt: time }, 201)
      }
      if (route === 'recover') {
        if (!await limit(db, 'recover', ip, time, 10 * MINUTE, 25)) throw rateLimited()
        const vault = requireKey(body.vaultId, 16)
        const key = await digest(requireKey(body.recoverToken))
        const token = randomKey()
        const result = await db.prepare('INSERT INTO sync_devices (token_hash, vault_id) SELECT ?, id FROM sync_vaults WHERE id = ? AND recover_hash = ?')
          .bind(await digest(token), vault, key).run()
        if (result.meta.changes !== 1) throw denied()
        return json({ vaultId: vault, deviceToken: token })
      }
      if (route === 'pair/redeem') {
        if (!await limit(db, 'pair-redeem', ip, time, 10 * MINUTE, 30)) throw rateLimited()
        const id = requireKey(body.pairId, 16)
        const ticket = await digest(requireKey(body.ticket))
        const token = randomKey()
        const hash = await digest(token)
        const [used, grant, payload] = await db.batch<{ vault_id: string; box: string }>([
          db.prepare('UPDATE sync_invites SET consumed_by = ? WHERE id = ? AND token_hash = ? AND expires_at > ? AND consumed_by IS NULL')
            .bind(hash, id, ticket, time),
          db.prepare('INSERT INTO sync_devices (token_hash, vault_id) SELECT ?, vault_id FROM sync_invites WHERE id = ? AND consumed_by = ?')
            .bind(hash, id, hash),
          db.prepare('SELECT vault_id, box FROM sync_invites WHERE id = ? AND consumed_by = ?').bind(id, hash),
        ])
        const row = payload.results[0]
        if (used.meta.changes !== 1 || grant.meta.changes !== 1 || !row) throw denied()
        return json({ vaultId: row.vault_id, box: JSON.parse(row.box), deviceToken: token })
      }

      const auth = await device(db, request)
      const vault = auth.vault_id
      if (route === 'head' || route === 'revision') {
        const version = route === 'head' ? null : body.version
        if (version !== null && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)) throw bad()
        if (route === 'revision' && version === null) throw bad()
        const row = await db.prepare(`SELECT r.box, r.version, r.created_at, e.masked_email
          FROM sync_vaults v JOIN sync_revisions r ON r.vault_id = v.id LEFT JOIN sync_email e ON e.vault_id = v.id
          WHERE v.id = ? AND r.version = coalesce(?, v.head) AND (r.version = v.head OR r.created_at >= ?)`)
          .bind(vault, version, time - 30 * DAY).first<{ box: string; version: number; created_at: number; masked_email: string | null }>()
        if (!row) throw new SyncHttpError(404, 'not_found')
        return json({ box: JSON.parse(row.box), version: row.version, createdAt: row.created_at, email: row.masked_email ?? null })
      }
      if (route === 'history') {
        const results = await db.prepare(`SELECT r.version, r.created_at AS createdAt FROM sync_revisions r JOIN sync_vaults v ON r.vault_id = v.id
          WHERE v.id = ? AND (r.version = v.head OR r.created_at >= ?) ORDER BY r.version DESC LIMIT 11`).bind(vault, time - 30 * DAY).all()
        return json({ versions: results.results })
      }
      if (route === 'push') {
        const base = body.expectedVersion
        if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 1 || base >= Number.MAX_SAFE_INTEGER || !isBox(body.box)) throw bad()
        if (!await limit(db, 'push', auth.hash, time, MINUTE, 30)) throw rateLimited()
        const committed = await db.prepare(`INSERT INTO sync_revisions (vault_id, version, box, created_at)
          SELECT id, head + 1, ?, ? FROM sync_vaults WHERE id = ? AND head = ?
            AND EXISTS (SELECT 1 FROM sync_devices WHERE token_hash = ? AND vault_id = sync_vaults.id)
          RETURNING version, created_at`)
          .bind(JSON.stringify(body.box), time, vault, base, auth.hash).first<{ version: number; created_at: number }>()
        if (!committed) throw conflict()
        return json({ version: committed.version, createdAt: committed.created_at })
      }
      if (route === 'pair/create') {
        const id = requireKey(body.pairId, 16)
        const ticket = requireKey(body.ticketHash)
        if (!isBox(body.box, 1024)) throw bad()
        if (!await limit(db, 'pair-create', auth.hash, time, 10 * MINUTE, 10)) throw rateLimited()
        const expiresAt = time + 5 * MINUTE
        const [, result] = await db.batch([
          db.prepare('DELETE FROM sync_invites WHERE id IN (SELECT id FROM sync_invites WHERE expires_at < ? LIMIT 100)').bind(time),
          db.prepare(`INSERT INTO sync_invites (id, vault_id, issuer, token_hash, box, expires_at)
            SELECT ?, vault_id, token_hash, ?, ?, ? FROM sync_devices WHERE token_hash = ? AND vault_id = ?`)
            .bind(id, ticket, JSON.stringify(body.box), expiresAt, auth.hash, vault),
        ])
        if (result.meta.changes !== 1) throw denied()
        return json({ expiresAt }, 201)
      }
      if (route === 'recovery/rotate') {
        const result = await db.prepare('UPDATE sync_vaults SET recover_hash = ? WHERE id = ? AND EXISTS (SELECT 1 FROM sync_devices WHERE token_hash = ? AND vault_id = ?)')
          .bind(requireKey(body.recoverHash), vault, auth.hash, vault).run()
        if (result.meta.changes !== 1) throw denied()
      } else if (route === 'devices/revoke-others') {
        await db.batch([
          db.prepare('DELETE FROM sync_invites WHERE vault_id = ? AND EXISTS (SELECT 1 FROM sync_devices WHERE vault_id = ? AND token_hash = ?)')
            .bind(vault, vault, auth.hash),
          db.prepare('DELETE FROM sync_devices WHERE vault_id = ? AND token_hash != ? AND EXISTS (SELECT 1 FROM sync_devices WHERE vault_id = ? AND token_hash = ?)')
            .bind(vault, auth.hash, vault, auth.hash),
        ])
      } else if (route === 'devices/disconnect') {
        await db.prepare('DELETE FROM sync_devices WHERE token_hash = ?').bind(auth.hash).run()
      }
      return json({ ok: true })
    } catch (error) {
      if (error instanceof SyncHttpError) return json({ error: error.code }, error.status)
      return json({ error: 'sync_failed' }, 500)
    }
  }
}
