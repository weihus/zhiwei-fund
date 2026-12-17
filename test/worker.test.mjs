import assert from 'node:assert/strict'
import test from 'node:test'
import { createEastmoneyProviders } from '../src/providers/eastmoney.ts'
import { createSinaEstimateProvider } from '../src/providers/sina.ts'
import { createWorker } from '../src/worker.ts'

const searchPath = '/api/funds/search'
const navPath = '/api/funds/000001/nav'
const estimatePath = '/api/funds/000001/estimate'
const atNoon = () => Date.parse('2026-12-16T12:50:00+08:00')

function get(worker, path) {
  return worker.fetch(new Request(`https://example.test${path}`))
}

function history(incomeLabel = null) {
  return Response.json({
    ErrCode: 0,
    TotalCount: 1,
    Data: {
      SYType: incomeLabel,
      LSJZList: [{ FSRQ: '2026-12-15', DWJZ: '1.0420', LJJZ: '3.6150', JZZZL: '1.46' }],
    },
  })
}

test('search forwards Chinese queries and filters out other securities', async () => {
  const worker = createWorker(createEastmoneyProviders(async url => {
    assert.equal(url.searchParams.get('key'), '华夏成长')
    return Response.json({
      ErrCode: 0,
      Datas: [
        { CATEGORY: 700, CODE: '000001', NAME: '华夏成长混合', FundBaseInfo: { FTYPE: '混合型-灵活' } },
        { CATEGORY: 150, CODE: '000001', NAME: '平安银行' },
      ],
    })
  }))
  const response = await get(worker, `${searchPath}?q=${encodeURIComponent(' 华夏成长 ')}`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    source: 'eastmoney',
    items: [{ code: '000001', name: '华夏成长混合', type: '混合型-灵活' }],
  })
})

test('missing or failing estimates leave historical NAV independently available', async t => {
  t.mock.method(console, 'warn', () => {})
  const cases = [
    { estimate: () => Response.json({ success: true, errorCode: 0, data: [] }), reason: 'no_data' },
    {
      estimate: () => Response.json({
        success: true, errorCode: 0,
        data: [{ FCODE: '000001', GSZ: null, GZTIME: null, NAV: 1.042, PDATE: '2026-12-15' }],
      }),
      reason: 'no_data',
    },
    {
      estimate: () => Response.json({ success: false, errorCode: 403, data: null }),
      reason: 'upstream_error',
    },
    {
      estimate: () => new Response('<html><title>页面未找到</title></html>'),
      reason: 'upstream_error',
    },
    {
      estimate: () => { throw new DOMException('Timed out', 'TimeoutError') },
      reason: 'upstream_error',
    },
  ]
  for (const { estimate, reason } of cases) {
    const upstreamCalls = []
    const worker = createWorker(createEastmoneyProviders(async url => {
      upstreamCalls.push(url.hostname)
      return url.hostname === 'api.fund.eastmoney.com' ? history() : estimate()
    }))
    const nav = await get(worker, navPath)
    assert.deepEqual(upstreamCalls, ['api.fund.eastmoney.com'])
    assert.equal(nav.status, 200)
    assert.equal((await nav.json()).items[0].unitNav, '1.0420')

    const response = await get(worker, estimatePath)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      source: 'eastmoney-fund-valuation-last', code: '000001', status: 'unavailable', reason, estimate: null,
    })
    assert.deepEqual(upstreamCalls, ['api.fund.eastmoney.com', 'fundcomapi.tiantianfunds.com'])
  }
})

test('FundValuationLast uses its GET contract and normalizes available estimates', async () => {
  let fallbackCalled = false
  const worker = createWorker(createEastmoneyProviders(async (url, options) => {
    assert.equal(url.origin + url.pathname, 'https://fundcomapi.tiantianfunds.com/mm/newCore/FundValuationLast')
    assert.equal(options.method, 'GET')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      FCODES: '000001', FIELDS: 'FCODE,SHORTNAME,GSZZL,GZTIME,GSZ,NAV,PDATE',
    })
    return Response.json({
      success: true, errorCode: 0,
      data: [{ FCODE: '000001', GSZ: '1.0420', GSZZL: -0.18, GZTIME: '2026-12-16 10:05' }],
    })
  }), {
    now: atNoon,
    estimateFallbacks: [{ source: 'unexpected', async getEstimate() { fallbackCalled = true; return null } }],
  })
  const response = await get(worker, estimatePath)
  assert.equal(response.status, 200)
  assert.equal(fallbackCalled, false)
  assert.deepEqual(await response.json(), {
    source: 'eastmoney-fund-valuation-last', code: '000001', status: 'available',
    estimate: { estimatedNav: '1.0420', changePercent: '-0.18', estimatedAt: '2026-12-16T10:05:00+08:00' },
  })
})

test('Sina supplies the newest matching intraday estimate when the primary has no quote', async () => {
  const sources = []
  const primary = createEastmoneyProviders(async () => {
    sources.push('primary')
    return Response.json({
      success: true, errorCode: 0,
      data: [{ FCODE: '000001', GSZ: null, GSZZL: null, NAV: 1.042, PDATE: '2026-12-15' }],
    })
  })
  const sina = createSinaEstimateProvider(async (url, options) => {
    sources.push('fallback')
    assert.equal(url.origin + url.pathname, 'https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/FdFundService.getEstimateNetworthPic')
    assert.equal(options.method, 'GET')
    assert.deepEqual(Object.fromEntries(url.searchParams), { symbol: '000001' })
    return Response.json({ result: { status: { code: 0 }, data: {
      networth: [
        { symbol: '000001', pre_date: '2026-12-16', min_time: '11:29:00', pre_nav: '1.0560', nav_pct: '1.3422', pre_nav2: '1.0658', growthrate: 0.013422 },
        { symbol: '000001', pre_date: '2026-12-16', min_time: '10:32:00', pre_nav: '1.0450', nav_pct: '0.2879' },
        { symbol: '110022', pre_date: '2026-12-16', min_time: '11:32:00', pre_nav: '3.0759', nav_pct: '-1.6031' },
      ],
    } } })
  })
  const worker = createWorker(primary, { now: atNoon, estimateFallbacks: [sina] })
  const response = await get(worker, estimatePath)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    source: 'sina-estimate-networth', code: '000001', status: 'available',
    estimate: { estimatedNav: '1.0560', changePercent: '1.3422', estimatedAt: '2026-12-16T11:29:00+08:00' },
  })
  assert.deepEqual(sources, ['primary', 'fallback'])
})

test('estimates from the previous Beijing day are not returned as today', async () => {
  const staleEstimate = {
    estimatedNav: '1.0560', changePercent: '1.3422', estimatedAt: '2026-12-15T15:00:00+08:00',
  }
  const primary = createEastmoneyProviders()
  primary.estimate = { source: 'primary', getEstimate: async () => staleEstimate }
  const worker = createWorker(primary, {
    now: () => Date.parse('2026-12-15T16:10:00Z'), // Already 2026-12-16 in Beijing.
    estimateFallbacks: [{ source: 'fallback', getEstimate: async () => staleEstimate }],
  })
  const response = await get(worker, estimatePath)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    code: '000001', status: 'unavailable', estimate: null, reason: 'no_data', source: 'primary',
  })
})

test('history forwards pagination and date filters and identifies money market yield', async () => {
  const worker = createWorker(createEastmoneyProviders(async (url, options) => {
    assert.equal(options.headers.Referer, 'https://fund.eastmoney.com/')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      fundCode: '000001', pageIndex: '2', pageSize: '1', startDate: '2026-12-01', endDate: '2026-12-16',
    })
    return history('每万份收益')
  }))
  const response = await get(worker, `${navPath}?page=2&pageSize=1&startDate=2026-12-01&endDate=2026-12-16`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    source: 'eastmoney', code: '000001', page: 2, pageSize: 1, total: 1,
    kind: 'money-market-yield', incomeLabel: '每万份收益',
    items: [{ date: '2026-12-15', income: '1.0420', sevenDayAnnualizedPercent: '3.6150' }],
  })
})

test('invalid requests fail before reaching any provider', async () => {
  let calls = 0
  const worker = createWorker(createEastmoneyProviders(async () => {
    calls += 1
    return Response.json({})
  }))
  const invalidPaths = [searchPath, '/api/funds/1/nav', `${navPath}?pageSize=21`,
    `${navPath}?startDate=2026-02-29`, `${navPath}?startDate=2026-12-03&endDate=2026-12-01`]
  for (const path of invalidPaths) {
    const response = await get(worker, path)
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error, 'invalid_input')
  }
  const response = await worker.fetch(new Request(`https://example.test${estimatePath}`, { method: 'POST' }))
  assert.equal(response.status, 405)
  assert.equal(response.headers.get('allow'), 'GET')
  assert.equal(calls, 0)
})
