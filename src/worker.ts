import { beijingDay } from './estimate-time.ts'
import type { EstimateProvider, FundEstimateResult, FundProviders, NavQuery } from './providers/types.ts'

const SEARCH_PATH = '/api/funds/search'
const FUND_PATH = /^\/api\/funds\/([^/]+)\/(nav|estimate)$/
const MAX_PAGE = 100_000
const MAX_PAGE_SIZE = 20

class InvalidInput extends Error {}

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers)
  responseHeaders.set('Cache-Control', 'no-store')
  return Response.json(body, { status, headers: responseHeaders })
}

function readInteger(params: URLSearchParams, key: string, fallback: number, max: number): number {
  const value = params.get(key)
  if (value === null) return fallback
  const number = Number(value)
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new InvalidInput(`${key} must be an integer from 1 to ${max}`)
  }
  return number
}

function readDate(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key)
  if (value === null) return undefined
  const date = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value) {
    throw new InvalidInput(`${key} must be a valid date in YYYY-MM-DD format`)
  }
  return value
}

function readNavQuery(code: string, params: URLSearchParams): NavQuery {
  const startDate = readDate(params, 'startDate')
  const endDate = readDate(params, 'endDate')
  if (startDate && endDate && startDate > endDate) {
    throw new InvalidInput('startDate must be on or before endDate')
  }
  return {
    code,
    page: readInteger(params, 'page', 1, MAX_PAGE),
    pageSize: readInteger(params, 'pageSize', MAX_PAGE_SIZE, MAX_PAGE_SIZE),
    startDate,
    endDate,
  }
}

async function resolveEstimate(
  code: string,
  primary: EstimateProvider,
  fallbacks: readonly EstimateProvider[],
  now: () => number,
): Promise<FundEstimateResult> {
  let failed = false
  let partial: FundEstimateResult | undefined
  for (const provider of [primary, ...fallbacks]) {
    const { source } = provider
    try {
      const estimate = await provider.getEstimate(code)
      if (!estimate) continue
      const timestamp = Date.parse(estimate.estimatedAt)
      if (!Number.isFinite(timestamp) || beijingDay(timestamp) !== beijingDay(now())) continue
      const response = { source, code, status: 'available' as const, estimate }
      if (estimate.changePercent !== null) return response
      partial ??= response
    } catch (error) {
      failed = true
      console.warn(`Estimate provider ${source} failed`, error)
    }
  }
  return partial ?? {
    source: primary.source, code, status: 'unavailable', reason: failed ? 'upstream_error' : 'no_data', estimate: null,
  }
}

export function createWorker(providers: FundProviders, {
  estimateFallbacks = [], now = Date.now,
}: { estimateFallbacks?: readonly EstimateProvider[]; now?: () => number } = {}) {
  return {
    async fetch(request: Request): Promise<Response> {
      const { pathname, searchParams } = new URL(request.url)
      const match = FUND_PATH.exec(pathname)
      if (pathname !== SEARCH_PATH && !match) {
        return json({ error: 'not_found' }, 404)
      }
      if (request.method !== 'GET') {
        return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
      }

      try {
        if (!match) {
          const query = searchParams.get('q')?.trim()
          if (!query || query.length > 64) {
            throw new InvalidInput('q must contain 1 to 64 characters')
          }
          const { source } = providers.search
          const items = await providers.search.search(query)
          return json({ source, items })
        }

        const [, code, operation] = match
        if (!/^\d{6}$/.test(code)) throw new InvalidInput('code must contain exactly 6 digits')
        if (operation === 'nav') {
          const { source } = providers.nav
          const query = readNavQuery(code, searchParams)
          const history = await providers.nav.getHistory(query)
          return json({ source, code, page: query.page, pageSize: query.pageSize, ...history })
        }

        return json(await resolveEstimate(code, providers.estimate, estimateFallbacks, now))
      } catch (error) {
        if (error instanceof InvalidInput) {
          return json({ error: 'invalid_input', message: error.message }, 400)
        }
        console.warn('Fund data request failed', error)
        return json({ error: 'upstream_error' }, 502)
      }
    },
  }
}
