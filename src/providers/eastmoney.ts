import { normalizeEstimateTime } from '../estimate-time.ts'
import type {
  FundEstimate,
  FundProviders,
  FundSummary,
  NavHistory,
  NavQuery,
} from './types.ts'

const SEARCH_URL = 'https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx'
const NAV_URL = 'https://api.fund.eastmoney.com/f10/lsjz'
const ESTIMATE_URL = 'https://fundcomapi.tiantianfunds.com/mm/newCore/FundValuationLast'
const ESTIMATE_FIELDS = 'FCODE,SHORTNAME,GSZZL,GZTIME,GSZ,NAV,PDATE'
const TIMEOUT_MS = 7_000

type JsonObject = Record<string, unknown>

function asObject(value: unknown): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected an upstream JSON object')
  }
  return value as JsonObject
}

function asList(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error('Expected an upstream JSON array')
  }
  return value
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null
}

function decimal(value: unknown): string | null {
  if (value == null) return null
  const text = typeof value === 'number' ? String(value) : optionalString(value)
  if (text === null && typeof value === 'string') return null
  if (text === '--' || text === '-') return null
  if (text === null || !/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    throw new Error('Invalid upstream decimal')
  }
  return text
}

function checkStatus(payload: JsonObject): void {
  if (payload.ErrCode !== 0) {
    throw new Error('Eastmoney returned an API error')
  }
}

function parseSearch(value: unknown): FundSummary[] {
  const payload = asObject(value)
  checkStatus(payload)
  const results = new Map<string, FundSummary>()
  for (const item of payload.Datas === null ? [] : asList(payload.Datas)) {
    const row = asObject(item)
    if (row.CATEGORY !== 700) continue
    const code = optionalString(row.CODE)
    const name = optionalString(row.NAME)
    if (code === null || !/^\d{6}$/.test(code) || name === null) {
      throw new Error('Invalid fund search result')
    }
    if (results.has(code)) continue
    const info = row.FundBaseInfo == null ? {} : asObject(row.FundBaseInfo)
    results.set(code, { code, name, type: optionalString(info.FTYPE) })
  }
  return [...results.values()]
}

function parseHistory(value: unknown): NavHistory {
  const payload = asObject(value)
  checkStatus(payload)
  const total = payload.TotalCount
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
    throw new Error('Invalid upstream NAV total count')
  }
  const data = asObject(payload.Data)
  const rows = asList(data.LSJZList).map(item => {
    const row = asObject(item)
    const date = optionalString(row.FSRQ)
    if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('Invalid upstream NAV date')
    }
    return { date, unit: decimal(row.DWJZ), accumulated: decimal(row.LJJZ), change: row.JZZZL }
  })

  const incomeLabel = optionalString(data.SYType)
  if (incomeLabel) {
    return {
      total,
      kind: 'money-market-yield',
      incomeLabel,
      items: rows.map(row => ({
        date: row.date,
        income: row.unit,
        sevenDayAnnualizedPercent: row.accumulated,
      })),
    }
  }

  return {
    total,
    kind: 'nav',
    items: rows.map(row => ({
      date: row.date,
      unitNav: row.unit,
      accumulatedNav: row.accumulated,
      changePercent: decimal(row.change),
    })),
  }
}

function parseEstimate(value: unknown, code: string): FundEstimate | null {
  const payload = asObject(value)
  if (payload.success !== true || payload.errorCode !== 0) {
    throw new Error('Eastmoney returned a FundValuationLast API error')
  }
  if (payload.data === null) return null
  const rows = asList(payload.data).map(asObject)
  if (rows.length === 0) return null
  const row = rows.find(item => item.FCODE === code)
  if (!row) throw new Error('Estimate fund code does not match')

  // NAV and PDATE in this endpoint refer to the last published NAV, not an estimate.
  const estimatedNav = decimal(row.GSZ)
  if (estimatedNav === null) return null
  const estimatedAt = normalizeEstimateTime(row.GZTIME)
  if (!estimatedAt) throw new Error('Incomplete fund estimate')

  return { estimatedNav, changePercent: decimal(row.GSZZL), estimatedAt }
}

function historyUrl(query: NavQuery): URL {
  const url = new URL(NAV_URL)
  url.searchParams.set('fundCode', query.code)
  url.searchParams.set('pageIndex', String(query.page))
  url.searchParams.set('pageSize', String(query.pageSize))
  if (query.startDate) url.searchParams.set('startDate', query.startDate)
  if (query.endDate) url.searchParams.set('endDate', query.endDate)
  return url
}

export function createEastmoneyProviders(fetchUpstream: typeof fetch = fetch): FundProviders {
  async function request(url: URL, headers?: HeadersInit): Promise<Response> {
    const response = await fetchUpstream(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`)
    return response
  }

  return {
    search: {
      source: 'eastmoney',
      async search(query) {
        const url = new URL(SEARCH_URL)
        url.searchParams.set('m', '1')
        url.searchParams.set('key', query)
        const response = await request(url)
        return parseSearch(await response.json())
      },
    },
    nav: {
      source: 'eastmoney',
      async getHistory(query) {
        const response = await request(historyUrl(query), { Referer: 'https://fund.eastmoney.com/' })
        return parseHistory(await response.json())
      },
    },
    estimate: {
      source: 'eastmoney-fund-valuation-last',
      async getEstimate(code) {
        const url = new URL(ESTIMATE_URL)
        url.searchParams.set('FCODES', code)
        url.searchParams.set('FIELDS', ESTIMATE_FIELDS)
        const response = await request(url)
        return parseEstimate(await response.json(), code)
      },
    },
  }
}
