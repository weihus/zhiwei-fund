import { digest, isKey, mac, open, randomKey, seal } from './crypto.ts'
import { bad, clientAddress, denied, device, json, limit, rateLimited, requireKey, SyncHttpError } from './http.ts'
import type { Background, Body, Mailer, SyncDb, SyncEnv } from './http.ts'

const TEN_MINUTES = 600_000
const HOUR = 3_600_000

export function emailReady(env: SyncEnv, mail?: Mailer): boolean {
  return isKey(env.SYNC_ESCROW_KEY) && isKey(env.SYNC_EMAIL_SECRET) &&
    env.SYNC_ESCROW_KEY !== env.SYNC_EMAIL_SECRET && Boolean(mail || (env.SYNC_SEND_EMAIL && env.SYNC_EMAIL_FROM))
}

async function sendCode(env: SyncEnv, to: string, code: string): Promise<void> {
  if (!env.SYNC_SEND_EMAIL || !env.SYNC_EMAIL_FROM) throw new Error('Email is not configured')
  await env.SYNC_SEND_EMAIL.send({
    from: env.SYNC_EMAIL_FROM, to, subject: '知微基金账本验证码',
    text: `验证码：${code}。10 分钟内一次有效。不要分享此验证码。如果不是你发起的操作，请忽略。`,
  })
}

const escrowContext = (vault: string, generation: string) => `zhiwei:escrow:1:${vault}:${generation}`
const otpContext = (id: string, purpose: string, code: string) => `zhiwei:otp:1:${id}:${purpose}:${code}`

function addressOf(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254) throw bad()
  const address = value.trim().toLowerCase()
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address) || address.split('@')[0].length > 64) throw bad()
  return address
}

function randomOtp(): string {
  const sample = new Uint32Array(1)
  do { crypto.getRandomValues(sample) } while (sample[0] >= 4_294_000_000)
  return (sample[0] % 1_000_000).toString().padStart(6, '0')
}

type Escrow = { vault_id: string; generation: string; wrapped: string }

export async function handleRecovery(
  route: string, db: SyncDb, env: SyncEnv, request: Request, body: Body, now: number,
  background?: Background, mail?: Mailer,
): Promise<Response> {
  if (route === 'email/disable') {
    const auth = await device(db, request)
    await db.batch([
      db.prepare('DELETE FROM sync_challenges WHERE vault_id = ? AND EXISTS (SELECT 1 FROM sync_devices WHERE token_hash = ? AND vault_id = ?)')
        .bind(auth.vault_id, auth.hash, auth.vault_id),
      db.prepare('DELETE FROM sync_email WHERE vault_id = ? AND EXISTS (SELECT 1 FROM sync_devices WHERE token_hash = ? AND vault_id = ?)')
        .bind(auth.vault_id, auth.hash, auth.vault_id),
    ])
    return json({ ok: true })
  }
  if (!emailReady(env, mail)) throw new SyncHttpError(503, 'email_unavailable')
  const secret = env.SYNC_EMAIL_SECRET!
  const escrowKey = env.SYNC_ESCROW_KEY!
  const purpose = route.startsWith('email/enroll/') ? 'enroll' : 'recover'
  const auth = purpose === 'enroll' ? await device(db, request) : null
  const browserHash = await digest(requireKey(body.browserToken))
  const address = clientAddress(request)

  if (route.endsWith('/start')) {
    if (purpose === 'enroll' && body.consent !== true) throw bad()
    const email = addressOf(body.email)
    const lookup = await mac(secret, `zhiwei:email:1:${email}`)
    const masked = `${email[0]}***@${email.split('@')[1]}`
    if (!await limit(db, 'email-start-ip', address, now, HOUR, 20)) throw rateLimited()
    const maySend = await limit(db, 'email-start-address', lookup, now, HOUR, 4)
    const recovery = auth ? null : await db.prepare('SELECT vault_id, generation FROM sync_email WHERE lookup_hash = ?')
      .bind(lookup).first<Pick<Escrow, 'vault_id' | 'generation'>>()
    const vault = auth?.vault_id ?? recovery?.vault_id ?? null
    const ownEscrow = auth ? await db.prepare('SELECT generation FROM sync_email WHERE vault_id = ?')
      .bind(auth.vault_id).first<{ generation: string }>() : null
    const generation = ownEscrow?.generation ?? recovery?.generation ?? ''
    const id = randomKey(16)
    const code = randomOtp()
    await db.batch([
      db.prepare('DELETE FROM sync_challenges WHERE id IN (SELECT id FROM sync_challenges WHERE expires_at < ? LIMIT 100)').bind(now),
      db.prepare(`INSERT INTO sync_challenges
        (id, purpose, vault_id, email_hash, masked_email, generation, issued_by, browser_hash, otp_hash, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, purpose, vault, lookup, masked, generation, auth?.hash ?? null,
        browserHash, await mac(secret, otpContext(id, purpose, code)), now + TEN_MINUTES),
    ])
    if (maySend && vault) {
      const sending = Promise.resolve().then(() => (mail ?? sendCode)(env, email, code)).catch(() => {
        // Do not log recipients or provider payloads, or let provider failure reveal account existence.
      })
      if (background) background.waitUntil(sending)
      else await sending
    }
    return json({ challengeId: id, expiresAt: now + TEN_MINUTES }, 202)
  }

  const id = requireKey(body.challengeId, 16)
  const code = body.code
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw bad()
  if (!await limit(db, 'email-verify-ip', address, now, TEN_MINUTES, 40)) throw rateLimited()
  const expected = await mac(secret, otpContext(id, purpose, code))
  const claim = randomKey(16)
  const consume = db.prepare(`UPDATE sync_challenges SET attempts = attempts + 1,
    consumed_by = CASE WHEN otp_hash = ? THEN ? ELSE NULL END
    WHERE id = ? AND purpose = ? AND browser_hash = ? AND expires_at > ?
      AND consumed_by IS NULL AND attempts < 5 AND vault_id IS NOT NULL
      AND ((purpose = 'enroll' AND issued_by = ?
            AND EXISTS (SELECT 1 FROM sync_devices WHERE token_hash = issued_by AND vault_id = sync_challenges.vault_id)
            AND generation = coalesce((SELECT generation FROM sync_email WHERE vault_id = sync_challenges.vault_id), ''))
        OR (purpose = 'recover' AND EXISTS (SELECT 1 FROM sync_email
            WHERE vault_id = sync_challenges.vault_id AND lookup_hash = sync_challenges.email_hash
              AND generation = sync_challenges.generation)))`)
    .bind(expected, claim, id, purpose, browserHash, now, auth?.hash ?? null)
  if (auth) {
    const key = requireKey(body.dataKey)
    const generation = randomKey(16)
    const wrapped = await seal(escrowKey, escrowContext(auth.vault_id, generation), key)
    const [, enrolled] = await db.batch([
      consume,
      db.prepare(`INSERT INTO sync_email (vault_id, lookup_hash, masked_email, generation, wrapped)
        SELECT vault_id, email_hash, masked_email, ?, ? FROM sync_challenges
        WHERE id = ? AND consumed_by = ? AND NOT EXISTS (SELECT 1 FROM sync_email
          WHERE lookup_hash = sync_challenges.email_hash AND vault_id != sync_challenges.vault_id)
        ON CONFLICT(vault_id) DO UPDATE SET lookup_hash = excluded.lookup_hash, masked_email = excluded.masked_email,
          generation = excluded.generation, wrapped = excluded.wrapped`).bind(generation, JSON.stringify(wrapped), id, claim),
    ])
    if (enrolled.meta.changes !== 1) throw new SyncHttpError(401, 'enrollment_failed')
    return json({ ok: true })
  }

  const original = await db.prepare(`SELECT e.vault_id, e.generation, e.wrapped FROM sync_email e
    JOIN sync_challenges c ON c.vault_id = e.vault_id AND c.email_hash = e.lookup_hash AND c.generation = e.generation
    WHERE c.id = ? AND c.purpose = 'recover' AND c.browser_hash = ? AND c.otp_hash = ?
      AND c.consumed_by IS NULL AND c.attempts < 5 AND c.expires_at > ?`)
    .bind(id, browserHash, expected, now).first<Escrow>()
  const token = randomKey()
  const [, issued] = await db.batch([
    consume,
    db.prepare(`INSERT INTO sync_devices (token_hash, vault_id) SELECT ?, vault_id FROM sync_challenges
      WHERE id = ? AND consumed_by = ? AND generation = ?`).bind(await digest(token), id, claim, original?.generation ?? '-'),
  ])
  if (issued.meta.changes !== 1 || !original) throw denied()
  const key = await open(escrowKey, escrowContext(original.vault_id, original.generation), JSON.parse(original.wrapped))
  if (!isKey(key)) throw new Error('Invalid escrow')
  return json({ vaultId: original.vault_id, deviceToken: token, dataKey: key })
}
