import { digest } from '../../src/sync/crypto.ts'
import type { Watchlist } from '../watchlist.ts'

export type LedgerFingerprint = { hash: string | null; v2Hash: string | null }

export async function fingerprintLedger(data: Watchlist): Promise<{ hash: string; v2Hash: string | null }> {
  // A schema-only upgrade must not turn an unchanged ledger into a sync conflict.
  const v2 = data.trades.some(trade => trade.side === 'opening') ? null : { ...data, schemaVersion: 2 }
  const [hash, v2Hash] = await Promise.all([digest(JSON.stringify(data)), v2 && digest(JSON.stringify(v2))])
  return { hash, v2Hash }
}

export function matchesBase(fingerprint: LedgerFingerprint, baseHash: string): boolean {
  return fingerprint.hash === baseHash || fingerprint.v2Hash === baseHash
}
