import type { FundSummary } from '../src/providers/types.ts'
import { isTrade, validInventory } from './ledger.ts'
import type { OpeningHolding, Trade } from './ledger.ts'

export const WATCHLIST_KEY = 'zhiwei-fund:watchlist'
export const SCHEMA_VERSION = 4

export interface Group {
  id: string
  name: string
}

export interface SavedFund extends FundSummary {
  groupId: string | null
}

export interface Watchlist {
  schemaVersion: typeof SCHEMA_VERSION
  groups: Group[]
  funds: SavedFund[]
  trades: Trade[]
}

type StorageAccess = Pick<Storage, 'getItem' | 'setItem'>

export class WatchlistError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isGroup(value: unknown): value is Group {
  return record(value) && typeof value.id === 'string' && value.id.length > 0 &&
    typeof value.name === 'string' && value.name.trim().length > 0
}

function isFund(value: unknown): value is FundSummary {
  return record(value) && typeof value.code === 'string' && /^\d{6}$/.test(value.code) &&
    typeof value.name === 'string' && value.name.trim().length > 0 &&
    (typeof value.type === 'string' || value.type === null)
}

function validate(value: unknown): Watchlist {
  if (!record(value) || value.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.groups) ||
      !value.groups.every(isGroup) || !Array.isArray(value.funds)) {
    throw new WatchlistError('本地数据格式不正确，原始数据未改动。')
  }
  const groupIds = new Set(value.groups.map(group => group.id))
  const names = new Set(value.groups.map(group => group.name))
  const validFunds = value.funds.every((fund): fund is SavedFund =>
    record(fund) && (fund.groupId === null || (typeof fund.groupId === 'string' && groupIds.has(fund.groupId))) &&
    isFund(fund))
  if (!validFunds || new Set(value.funds.map(fund => fund.code)).size !== value.funds.length ||
      groupIds.size !== value.groups.length || names.size !== value.groups.length) {
    throw new WatchlistError('本地分组或基金记录不完整，原始数据未改动。')
  }
  const codes = new Set(value.funds.map(fund => fund.code))
  if (!Array.isArray(value.trades) || !value.trades.every(isTrade) ||
      new Set(value.trades.map(trade => trade.id)).size !== value.trades.length ||
      !value.trades.every(trade => codes.has(trade.code)) || !validInventory(value.trades)) {
    throw new WatchlistError('本地交易记录不完整，原始数据未改动。')
  }
  return { schemaVersion: SCHEMA_VERSION, groups: value.groups, funds: value.funds, trades: value.trades }
}

function createId(): string {
  return [...crypto.getRandomValues(new Uint32Array(4))].map(part => part.toString(36)).join('-')
}

export function emptyWatchlist(): Watchlist {
  return { schemaVersion: SCHEMA_VERSION, groups: [], funds: [], trades: [] }
}

function readVersioned(value: unknown): Record<string, unknown> & { schemaVersion: number } {
  if (!record(value) || typeof value.schemaVersion !== 'number' ||
      !Number.isInteger(value.schemaVersion) || value.schemaVersion < 0) {
    throw new WatchlistError('本地数据缺少有效的版本号，原始数据未改动。')
  }
  if (value.schemaVersion > SCHEMA_VERSION) {
    throw new WatchlistError('数据来自更新的应用。请更新后重试，原始数据未改动。')
  }
  return value as Record<string, unknown> & { schemaVersion: number }
}

export function decodeWatchlist(value: unknown): Watchlist {
  const data = readVersioned(value)
  if (data.schemaVersion === SCHEMA_VERSION) return validate(data)
  if (data.schemaVersion >= 2) return validate({ ...data, schemaVersion: SCHEMA_VERSION })
  let previous: Record<string, unknown> = data
  if (data.schemaVersion === 0) {
    if (!Array.isArray(data.funds) || !data.funds.every(isFund)) {
      throw new WatchlistError('旧版数据迁移失败，原始数据未改动。')
    }
    previous = { schemaVersion: 1, groups: [], funds: data.funds.map(fund => ({ ...fund, groupId: null })) }
  }
  return validate({ ...previous, schemaVersion: SCHEMA_VERSION, trades: [] })
}

export function loadWatchlist(storage: StorageAccess): Watchlist {
  const raw = storage.getItem(WATCHLIST_KEY)
  if (raw === null) return emptyWatchlist()

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new WatchlistError('本地数据无法读取，原始数据未改动。')
  }
  const data = readVersioned(value)
  if (data.schemaVersion === SCHEMA_VERSION) return validate(data)

  storage.setItem(`${WATCHLIST_KEY}:backup:v${data.schemaVersion}:${Date.now()}:${createId()}`, raw)
  const migrated = decodeWatchlist(data)
  if (storage.getItem(WATCHLIST_KEY) !== raw) {
    throw new WatchlistError('本地数据已在另一个页面更新，请重新加载。')
  }
  saveWatchlist(storage, migrated)
  return migrated
}

export function saveWatchlist(storage: StorageAccess, data: Watchlist): void {
  storage.setItem(WATCHLIST_KEY, JSON.stringify(validate(data)))
}

export function setGroup(data: Watchlist, name: string, id?: string): Watchlist {
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > 24) throw new WatchlistError('分组名需要 1–24 个字符。')
  if (trimmed === '全部' || trimmed === '未分组' ||
      data.groups.some(group => group.name === trimmed && group.id !== id)) {
    throw new WatchlistError('该分组名已存在。')
  }
  if (id !== undefined) {
    if (!data.groups.some(group => group.id === id)) throw new WatchlistError('分组已不存在。')
    return { ...data, groups: data.groups.map(group => group.id === id ? { ...group, name: trimmed } : group) }
  }
  return { ...data, groups: [...data.groups, { id: createId(), name: trimmed }] }
}

export function removeGroup(data: Watchlist, id: string): Watchlist {
  return {
    ...data,
    groups: data.groups.filter(group => group.id !== id),
    funds: data.funds.map(fund => fund.groupId === id ? { ...fund, groupId: null } : fund),
  }
}

function assertGroup(data: Watchlist, id: string | null): void {
  if (id !== null && !data.groups.some(group => group.id === id)) {
    throw new WatchlistError('目标分组已不存在。')
  }
}

export function addFund(data: Watchlist, fund: FundSummary, groupId: string | null): Watchlist {
  if (data.funds.some(item => item.code === fund.code)) return data
  assertGroup(data, groupId)
  return { ...data, funds: [...data.funds, { ...fund, groupId }] }
}

export function moveFund(data: Watchlist, code: string, groupId: string | null): Watchlist {
  assertGroup(data, groupId)
  return { ...data, funds: data.funds.map(fund => fund.code === code ? { ...fund, groupId } : fund) }
}

export function reorderFund(data: Watchlist, code: string, neighborCode: string): Watchlist {
  const from = data.funds.findIndex(fund => fund.code === code)
  const to = data.funds.findIndex(fund => fund.code === neighborCode)
  if (from < 0 || to < 0 || from === to) return data
  const funds = [...data.funds]
  funds[from] = data.funds[to]
  funds[to] = data.funds[from]
  return { ...data, funds }
}

export function removeFund(data: Watchlist, code: string): Watchlist {
  if (data.trades.some(trade => trade.code === code)) {
    throw new WatchlistError('这只基金还有记账记录，不能直接移除自选。')
  }
  return { ...data, funds: data.funds.filter(fund => fund.code !== code) }
}

export function recordTrade(data: Watchlist, trade: Trade): Watchlist {
  if (!data.funds.some(fund => fund.code === trade.code)) throw new WatchlistError('请先把基金加入自选。')
  if (trade.side === 'opening' && data.trades.some(entry => entry.code === trade.code)) {
    throw new WatchlistError('这只基金已有记账记录，不能再录入期初持仓。')
  }
  const trades = [...data.trades, trade]
  if (!validInventory(trades)) throw new WatchlistError('该净值日的可赎回份额不足，待确认买入不计入可用份额。')
  return { ...data, trades }
}

export function updateOpeningHolding(data: Watchlist, original: OpeningHolding, replacement: OpeningHolding): Watchlist {
  const current = data.trades.find(trade => trade.id === original.id)
  if (current?.side !== 'opening' || current.code !== original.code || current.recordedAt !== original.recordedAt ||
      current.shares !== original.shares || current.cost !== original.cost || current.unitCost !== original.unitCost) {
    throw new WatchlistError('期初持仓已在别处修改或删除，请重新打开后再试。')
  }
  if (!isTrade(replacement) || replacement.id !== current.id || replacement.code !== current.code ||
      replacement.recordedAt !== current.recordedAt) throw new WatchlistError('期初持仓记录无效。')
  const trades = data.trades.map(trade => trade.id === current.id ? replacement : trade)
  if (!validInventory(trades)) throw new WatchlistError('修改后已有赎回将超过持有份额，请先核对相关赎回记录。')
  return { ...data, trades }
}

export function removeTrade(data: Watchlist, id: string): Watchlist {
  const trades = data.trades.filter(trade => trade.id !== id)
  if (!validInventory(trades)) throw new WatchlistError('删除后已有赎回将超过持有份额，请先纠正相关赎回记录。')
  return { ...data, trades }
}
