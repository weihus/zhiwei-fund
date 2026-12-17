import { digest } from '../../src/sync/crypto.ts'
import type { Watchlist } from '../watchlist.ts'

export type LedgerFingerprint = { hash: string | null; legacyHashes: readonly string[] }

export async function fingerprintLedger(data: Watchlist): Promise<LedgerFingerprint & { hash: string }> {
  // A schema-only upgrade must not turn an unchanged ledger into a sync conflict.
  const hasOpening = data.trades.some(trade => trade.side === 'opening')
  const hasUnitCost = data.trades.some(trade => trade.side === 'opening' && trade.unitCost !== undefined)
  const legacyVersions = hasUnitCost ? [] : hasOpening ? [3] : [3, 2]
  const [hash, ...legacyHashes] = await Promise.all([
    digest(JSON.stringify(data)),
    ...legacyVersions.map(schemaVersion => digest(JSON.stringify({ ...data, schemaVersion }))),
  ])
  return { hash, legacyHashes }
}

export function matchesBase(fingerprint: LedgerFingerprint, baseHash: string): boolean {
  return fingerprint.hash === baseHash || fingerprint.legacyHashes.includes(baseHash)
}
