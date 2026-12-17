import { isKey, object } from '../../src/sync/crypto.ts'
import { decodeWatchlist, emptyWatchlist, saveWatchlist, WATCHLIST_KEY } from '../watchlist.ts'
import type { Watchlist } from '../watchlist.ts'
import { fingerprintLedger } from './fingerprint.ts'
import type { LedgerFingerprint } from './fingerprint.ts'

export const BINDING_KEY = 'zhiwei-fund:sync:v1'
export const JOURNAL_KEY = 'zhiwei-fund:sync:restore-pending'
const BACKUP_KEY = 'zhiwei-fund:watchlist:sync-backup'

export type Credentials = { vaultId: string; deviceToken: string; dataKey: string }
export type Binding = Credentials & { v: 1; version: number; baseHash: string; lastSynced: number; email: string | null }
export type Local = { raw: string | null; data: Watchlist | null } & LedgerFingerprint
export type SyncStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function supportsSync(): boolean {
  return isSecureContext && Boolean(navigator.locks && crypto.subtle)
}

export async function ledgerLock<T>(action: () => T | Promise<T>): Promise<T> {
  if (!navigator.locks) return action()
  return navigator.locks.request('zhiwei-fund:ledger-writing', action)
}

export function readBinding(storage: SyncStorage): Binding | null {
  if (storage.getItem(JOURNAL_KEY)) return null
  const raw = storage.getItem(BINDING_KEY)
  if (!raw) return null
  const value = object(JSON.parse(raw))
  if (value?.v !== 1 || !isKey(value.vaultId, 16) || !isKey(value.deviceToken) || !isKey(value.dataKey) ||
      !isKey(value.baseHash) || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 1 ||
      typeof value.lastSynced !== 'number' || !Number.isFinite(value.lastSynced) ||
      !(value.email === null || typeof value.email === 'string')) throw new Error('本机同步设置不完整，请重新连接。')
  return value as Binding
}

export async function snapshot(storage: SyncStorage): Promise<Local> {
  const raw = storage.getItem(WATCHLIST_KEY)
  let data: Watchlist | null
  try { data = raw === null ? emptyWatchlist() : decodeWatchlist(JSON.parse(raw)) }
  catch { data = null }
  const fingerprint = data === null ? { hash: null, legacyHashes: [] } : await fingerprintLedger(data)
  return { raw, data, ...fingerprint }
}

export function empty(data: Watchlist | null): boolean {
  return data !== null && data.funds.length === 0 && data.groups.length === 0 && data.trades.length === 0
}

export function sameBinding(storage: SyncStorage, bindingRaw: string | null): boolean {
  return storage.getItem(BINDING_KEY) === bindingRaw && storage.getItem(JOURNAL_KEY) === null
}

export function storeBinding(storage: SyncStorage, binding: Binding | null): void {
  if (binding === null) storage.removeItem(BINDING_KEY)
  else storage.setItem(BINDING_KEY, JSON.stringify(binding))
}

function restoreRaw(storage: SyncStorage, key: string, raw: string | null): void {
  if (raw === null) storage.removeItem(key)
  else storage.setItem(key, raw)
}

// Called inside the same lock as ordinary ledger writes. A crash with the journal set
// disables automatic sync until the user explicitly disconnects/reconnects the device.
export function replaceSnapshot(storage: SyncStorage, oldRaw: string | null, oldBinding: string | null,
  next: Watchlist, binding: Binding | null, manual: boolean): void {
  if (!sameBinding(storage, oldBinding) || storage.getItem(WATCHLIST_KEY) !== oldRaw) {
    throw new Error('本机账本或绑定已改变，请重新检查后再恢复。')
  }
  if (oldRaw !== null) storage.setItem(`${BACKUP_KEY}:${manual ? 'manual' : 'auto'}`, oldRaw)
  storage.setItem(JOURNAL_KEY, '1')
  try {
    saveWatchlist(storage, next)
    storeBinding(storage, binding)
    storage.removeItem(JOURNAL_KEY)
  } catch (error) {
    try {
      restoreRaw(storage, WATCHLIST_KEY, oldRaw)
      restoreRaw(storage, BINDING_KEY, oldBinding)
      storage.removeItem(JOURNAL_KEY)
    } catch { /* retain the journal, fail closed */ }
    throw error
  }
}

export function localBackup(storage: SyncStorage): string | null {
  return storage.getItem(`${BACKUP_KEY}:manual`) ?? storage.getItem(`${BACKUP_KEY}:auto`)
}
