import { useId, useState } from 'react'
import { beijingDay } from '../src/estimate-time.ts'
import type { NavHistory } from '../src/providers/types.ts'
import { LedgerPanel } from './LedgerPanel.tsx'
import { formatMoney, formatRate, formatShares, supportsLedger } from './ledger.ts'
import type { OpeningHolding, Position, Trade } from './ledger.ts'
import type { AvailableEstimate, FundQuote } from './order.ts'
import { roundEstimateChange } from './quote-format.ts'
import type { Group, SavedFund } from './watchlist.ts'

function percent(value: string | null, signed = false): string {
  if (value === null) return '—'
  return `${signed && Number(value) > 0 ? '+' : ''}${value.replace(/^\+/, '')}%`
}

function tone(value: string | null): string {
  return Number(value) > 0 ? 'positive' : Number(value) < 0 ? 'negative' : ''
}

const estimateSources: Readonly<Record<string, string>> = {
  'eastmoney-fund-valuation-last': '天天基金',
  'sina-estimate-networth': '新浪财经',
}

interface NavSnapshotProps {
  label: string
  valueLabel: string
  value: string | null
  change: string | null
  at: string
  source?: string
}

function NavSnapshot({ label, valueLabel, value, change, at, source }: NavSnapshotProps) {
  return <div className="quote-snapshot" role="group" aria-label={label}>
    <p className="quote-label">{label}</p>
    <dl className="quote-values">
      <div><dt className="sr-only">{valueLabel}</dt><dd className="quote-value">{value ?? '—'}</dd></div>
      <div><dt className="sr-only">涨跌幅</dt><dd className={`quote-change ${tone(change)}`}>{percent(change, true)}</dd></div>
    </dl>
    <p className="quote-meta">
      <time dateTime={at}>{at.slice(0, 16).replace('T', ' ')}</time>
      {source && <span>{source}</span>}
    </p>
  </div>
}

function EstimateMetrics({ result }: { result: AvailableEstimate }) {
  const { source, estimate: { estimatedAt, estimatedNav, changePercent } } = result
  if (estimatedAt.slice(0, 10) !== beijingDay(Date.now())) return null
  return <NavSnapshot label="今日估算" valueLabel="估算净值" value={estimatedNav} change={roundEstimateChange(changePercent)}
    at={estimatedAt} source={estimateSources[source] ?? source} />
}

function NavMetrics({ nav }: { nav: NavHistory }) {
  if (nav.kind === 'money-market-yield') {
    const row = nav.items[0]
    if (!row) return <p className="muted">暂无收益数据</p>
    return <div className="quote-snapshot" role="group" aria-label="已公布收益">
      <p className="quote-label">已公布收益</p>
      <dl className="fund-metrics">
        <div><dt>{nav.incomeLabel}</dt><dd>{row.income ?? '—'}</dd></div>
        <div><dt>七日年化</dt><dd>{percent(row.sevenDayAnnualizedPercent)}</dd></div>
      </dl>
      <p className="quote-meta"><time dateTime={row.date}>{row.date}</time></p>
    </div>
  }
  const row = nav.items[0]
  if (!row) return <p className="muted">暂无净值</p>
  return <NavSnapshot label="已公布" valueLabel="单位净值" value={row.unitNav} change={row.changePercent} at={row.date} />
}

interface FundRowProps {
  fund: SavedFund
  groups: Group[]
  quote: FundQuote
  trades: readonly Trade[]
  position: Position
  onMove: (id: string | null) => void
  onRemove: () => void
  onRecordTrade: (trade: Trade) => Promise<boolean>
  onEditOpening: (original: OpeningHolding, replacement: OpeningHolding) => Promise<boolean>
  onRemoveTrade: (id: string) => Promise<boolean>
  orderControls?: { up?: () => void; down?: () => void }
}

export function FundRow({ fund, groups, quote, trades, position, onMove, onRemove, onRecordTrade, onEditOpening, onRemoveTrade, orderControls }: FundRowProps) {
  const [ledgerOpen, setLedgerOpen] = useState(false)
  const ledgerId = useId()
  const { estimate } = quote
  const ledgerSummary = trades.length > 0
    ? `${formatShares(position.shares)} 份 · ${position.valuation?.source === 'estimate' ? '估算持有收益' : '持有收益'} ${formatMoney(position.holdingProfit, true)}（${formatRate(position.holdingRate)}）${position.pending > 0 ? ` · ${position.pending} 笔待确认` : ''}`
    : null
  return <li className="fund-row">
    <div className="fund-identity">
      <h3>{fund.name}</h3>
      <p className="muted fund-meta">
        <span><span className="fund-code">{fund.code}</span>{fund.type && ` · ${fund.type}`}</span>
        {ledgerSummary && <span className="fund-position">{ledgerSummary}</span>}
      </p>
    </div>
    <div className="fund-quote" aria-busy={quote.state === 'loading'}>
      <div className="quote-grid">
        {estimate && <EstimateMetrics result={estimate} />}
        {quote.nav && <NavMetrics nav={quote.nav} />}
      </div>
      {!quote.nav && quote.state === 'loading' && <p className="muted">正在读取净值…</p>}
      {quote.state === 'failed' && <p className="muted">{quote.nav ? '刷新失败，显示上次结果' : '暂时无法读取净值'}</p>}
    </div>
    <div className="fund-actions">
      {groups.length > 0 && <select aria-label={`移动 ${fund.name} 到分组`} value={fund.groupId ?? ''}
        onChange={event => onMove(event.target.value || null)}>
        <option value="">未分组</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>}
      <button type="button" className="quiet danger" aria-label={`移除 ${fund.name}`} onClick={onRemove}
        disabled={trades.length > 0} title={trades.length > 0 ? '有记账记录时不能移除' : undefined}>移除</button>
      {orderControls && <div className="order-controls">
        <button type="button" className="quiet" onClick={orderControls.up} disabled={!orderControls.up}
          aria-label={`上移 ${fund.name}`}>↑</button>
        <button type="button" className="quiet" onClick={orderControls.down} disabled={!orderControls.down}
          aria-label={`下移 ${fund.name}`}>↓</button>
      </div>}
    </div>
    <button type="button" className="quiet ledger-toggle" aria-expanded={ledgerOpen} aria-controls={ledgerId}
      onClick={() => setLedgerOpen(open => !open)}>
      <span className="ledger-chevron" aria-hidden="true">›</span> 持仓记账
      {ledgerSummary && <span className="muted ledger-compact-summary"> · {ledgerSummary}</span>}
    </button>
    <LedgerPanel id={ledgerId} open={ledgerOpen} code={fund.code} available={supportsLedger(fund, quote.nav)}
      trades={trades} position={position} onRecord={onRecordTrade} onEditOpening={onEditOpening} onRemove={onRemoveTrade} />
  </li>
}
