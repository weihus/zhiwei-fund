import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types'
import { MAX_BOX, digest, isKey, object } from './crypto.ts'

export interface SyncEnv {
  SYNC_DB?: D1Database
  SYNC_ESCROW_KEY?: string
  SYNC_EMAIL_SECRET?: string
  SYNC_SEND_EMAIL?: { send(message: { from: string; to: string; subject: string; text: string }): Promise<unknown> }
  SYNC_EMAIL_FROM?: string
}

export type SyncDb = D1DatabaseSession
export type Device = { hash: string; vault_id: string }
export type Body = Record<string, unknown>
export type Mailer = (env: SyncEnv, to: string, code: string) => Promise<void>
export type Background = { waitUntil(promise: Promise<unknown>): void }

export class SyncHttpError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
}

export const bad = () => new SyncHttpError(400, 'invalid_request')
export const denied = () => new SyncHttpError(401, 'unauthorized')
export const conflict = () => new SyncHttpError(409, 'version_conflict')

export function requireKey(value: unknown, size = 32): string {
  if (!isKey(value, size)) throw bad()
  return value
}

export async function readBody(request: Request): Promise<Body> {
  const max = MAX_BOX + 1024
  if (Number(request.headers.get('content-length')) > max) throw new SyncHttpError(413, 'too_large')
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw bad()
  const reader = request.body?.getReader()
  if (!reader) throw bad()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) throw new SyncHttpError(413, 'too_large')
      text += decoder.decode(value, { stream: true })
    }
    const parsed = object(JSON.parse(text + decoder.decode()) as unknown)
    if (!parsed) throw bad()
    return parsed
  } catch (error) {
    try { await reader.cancel() } catch { /* closed */ }
    throw error instanceof SyncHttpError ? error : bad()
  }
}

export async function device(db: SyncDb, request: Request): Promise<Device> {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1]
  if (!isKey(token)) throw denied()
  const hash = await digest(token)
  const row = await db.prepare('SELECT vault_id FROM sync_devices WHERE token_hash = ?').bind(hash).first<{ vault_id: string }>()
  if (!row) throw denied()
  return { hash, vault_id: row.vault_id }
}

export async function limit(db: SyncDb, event: string, subject: string, now: number, window: number, cap: number): Promise<boolean> {
  const ends = (Math.floor(now / window) + 1) * window
  const bucket = await digest(JSON.stringify([event, subject, ends]))
  const [result] = await db.batch([
    db.prepare(`INSERT INTO sync_limits (bucket, hits, expires_at) VALUES (?, 1, ?)
      ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 WHERE hits < ?`).bind(bucket, ends, cap),
    db.prepare('DELETE FROM sync_limits WHERE bucket IN (SELECT bucket FROM sync_limits WHERE expires_at < ? LIMIT 25)').bind(now),
  ])
  return result.meta.changes === 1
}

export function clientAddress(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? 'local'
}

export const rateLimited = () => new SyncHttpError(429, 'rate_limited')
