import { backupContext, digest, isBox, isKey, object, open, pairContext, randomKey, seal, snapshotContext } from '../../src/sync/crypto.ts'
import type { Box } from '../../src/sync/crypto.ts'
import { decodeWatchlist } from '../watchlist.ts'
import type { Watchlist } from '../watchlist.ts'
import { fingerprintLedger } from './fingerprint.ts'
import type { LedgerFingerprint } from './fingerprint.ts'
import type { Binding, Credentials } from './storage.ts'

export type Cloud = LedgerFingerprint & { data: Watchlist; hash: string; version: number; createdAt: number; email: string | null }
export type Pair = { id: string; ticket: string; key: string }
export type Recovery = { vaultId: string; recoverToken: string; dataKey: string }
export type Challenge = { browserToken: string; challengeId: string; expiresAt: number }
export type Capabilities = { sync: boolean; email: boolean; maxBox: number }
export class SyncApiError extends Error {
  readonly status: number
  constructor(status: number, code: string) {
    const labels: Record<string, string> = {
      unauthorized: '凭据、配对链接或验证码无效、已过期或已使用。',
      email_unavailable: '此环境尚未配置邮箱找回。', sync_unavailable: '此环境尚未配置跨设备同步。',
      version_conflict: '云端账本已有新版本，请重新核对。', rate_limited: '操作太频繁，请稍后再试。',
      too_large: '账本太大，暂不能上传。请先保留加密备份。', not_found: '该版本不可用或已超过保留期限。',
      enrollment_failed: '验证码无效、已过期，或此邮箱已绑定另一本账本。', invalid_request: '同步请求的数据格式有误。',
    }
    super(labels[code] ?? '暂时无法连接同步服务，请稍后重试。')
    this.status = status
  }
}

export async function api<T>(route: string, body?: object, token?: string): Promise<T> {
  const headers = new Headers()
  if (body) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  let response: Response
  try {
    response = await fetch(`/api/sync/${route}`, { method: body ? 'POST' : 'GET', cache: 'no-store',
      mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(15_000), headers,
      body: body ? JSON.stringify(body) : undefined })
  } catch { throw new Error('网络暂不可用，未同步的改动仍保留在本机。') }
  let value: unknown
  try { value = await response.json() } catch { throw new SyncApiError(response.status, 'sync_failed') }
  if (!response.ok) throw new SyncApiError(response.status, String(object(value)?.error ?? ''))
  return value as T
}

export function makeRecovery(vaultId = randomKey(16), dataKey = randomKey()): Recovery {
  return { vaultId, dataKey, recoverToken: randomKey() }
}

export function recoveryCode(value: Recovery): string {
  return ['ZW1', value.vaultId, value.recoverToken, value.dataKey].join('.')
}

export function parseRecovery(input: string): Recovery {
  const [format, vaultId, recoverToken, dataKey, extra] = input.replace(/\s/g, '').split('.')
  if (format !== 'ZW1' || extra !== undefined || !isKey(vaultId, 16) || !isKey(recoverToken) || !isKey(dataKey)) {
    throw new Error('恢复码格式不正确。请输入完整的 ZW1 恢复码。')
  }
  return { vaultId, recoverToken, dataKey }
}

export function readPair(input: string, origin: string): Pair {
  const url = new URL(input)
  const [format, id, ticket, key, extra] = (new URLSearchParams(url.hash.slice(1)).get('pair') ?? '').split('.')
  if (url.origin !== origin || format !== 'ZP1' || extra !== undefined || !isKey(id, 16) || !isKey(ticket) || !isKey(key)) {
    throw new Error('请使用本网站生成的有效配对链接。')
  }
  return { id, ticket, key }
}

export function takeInitialPair(): string {
  const url = new URL(location.href)
  if (!new URLSearchParams(url.hash.slice(1)).has('pair')) return ''
  history.replaceState(history.state, '', `${url.pathname}${url.search}`)
  return url.href
}

export async function createPair(binding: Binding): Promise<{ link: string; expiresAt: number }> {
  const id = randomKey(16), ticket = randomKey(), key = randomKey()
  const box = await seal(key, pairContext(id), { vaultId: binding.vaultId, dataKey: binding.dataKey })
  const { expiresAt } = await api<{ expiresAt: number }>('pair/create', { pairId: id, ticketHash: await digest(ticket), box }, binding.deviceToken)
  const link = new URL('/', location.origin)
  link.hash = `pair=ZP1.${id}.${ticket}.${key}`
  return { link: link.href, expiresAt }
}

export async function redeemPair(pair: Pair): Promise<Credentials> {
  const { vaultId, deviceToken, box } = await api<{ vaultId: string; deviceToken: string; box: Box }>('pair/redeem', { pairId: pair.id, ticket: pair.ticket })
  const data = object(await open(pair.key, pairContext(pair.id), box))
  if (!isKey(vaultId, 16) || !isKey(deviceToken) || data?.vaultId !== vaultId || !isKey(data?.dataKey)) {
    throw new Error('无法验证配对数据。请在原设备重新生成配对链接。')
  }
  return { vaultId, deviceToken, dataKey: data.dataKey }
}

export async function getCloud(creds: Credentials, version?: number): Promise<Cloud> {
  const result = await api<{ box: Box; version: number; createdAt: number; email: string | null }>(
    version === undefined ? 'head' : 'revision', version === undefined ? {} : { version }, creds.deviceToken)
  if (!Number.isSafeInteger(result.version) || result.version < 1 || (version !== undefined && result.version !== version) ||
      !Number.isFinite(result.createdAt)) throw new Error('云端版本无效。')
  const payload = await open(creds.dataKey, snapshotContext(creds.vaultId, result.version), result.box)
    .catch(() => { throw new Error('无法解密云端账本，原有本地数据已保留。') })
  const data = decodeWatchlist(payload)
  return { data, ...await fingerprintLedger(data), version: result.version, createdAt: result.createdAt,
    email: typeof result.email === 'string' ? result.email : null }
}

export async function makeBackup(data: Watchlist, credentials: Pick<Credentials, 'vaultId' | 'dataKey'>): Promise<string> {
  const box = await seal(credentials.dataKey, backupContext(credentials.vaultId), decodeWatchlist(data))
  if (!isBox(box)) throw new Error('备份超过大小上限。')
  return JSON.stringify({ format: 'zhiwei-backup', v: 1, vaultId: credentials.vaultId, box })
}

export async function openBackup(text: string, code: Recovery): Promise<Watchlist> {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('无法识别此备份文件。') }
  const file = object(value)
  if (file?.v !== 1 || file.format !== 'zhiwei-backup' || file.vaultId !== code.vaultId || !isBox(file.box)) {
    throw new Error('备份格式不正确，或恢复码与该备份不是同一账本。')
  }
  const contents = await open(code.dataKey, backupContext(code.vaultId), file.box)
    .catch(() => { throw new Error('无法解密备份，请核对恢复码或文件完整性。') })
  return decodeWatchlist(contents)
}
