export interface FundSummary {
  code: string
  name: string
  type: string | null
}

export interface NavQuery {
  code: string
  page: number
  pageSize: number
  startDate?: string
  endDate?: string
}

export interface NavPoint {
  date: string
  unitNav: string | null
  accumulatedNav: string | null
  changePercent: string | null
}

export interface MoneyMarketPoint {
  date: string
  income: string | null
  sevenDayAnnualizedPercent: string | null
}

export type NavHistory = { total: number } & (
  | { kind: 'nav'; items: NavPoint[] }
  | { kind: 'money-market-yield'; incomeLabel: string; items: MoneyMarketPoint[] }
)

export interface FundEstimate {
  estimatedNav: string
  changePercent: string | null
  estimatedAt: string
}

export interface EstimateProvider {
  source: string
  getEstimate(code: string): Promise<FundEstimate | null>
}

export type FundEstimateResult = { source: string; code: string } & (
  | { status: 'available'; estimate: FundEstimate }
  | { status: 'unavailable'; reason: 'no_data' | 'upstream_error'; estimate: null }
)

export interface FundProviders {
  search: {
    source: string
    search(query: string): Promise<FundSummary[]>
  }
  nav: {
    source: string
    getHistory(query: NavQuery): Promise<NavHistory>
  }
  estimate: EstimateProvider
}
