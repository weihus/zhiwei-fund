import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { beijingDay } from '../src/estimate-time.ts'
import { LedgerError, createTrade, formatMoney, formatShares, portfolio, settleAmounts } from './ledger.ts'
import type { Position, Trade } from './ledger.ts'

function profitTone(value: bigint | null): string {
  return value === null || value === 0n ? '' : value > 0n ? 'positive' : 'negative'
}

export function PortfolioPanel({ positions }: { positions: readonly Position[] }) {
  const totals = portfolio(positions)
  return <section className="panel portfolio" aria-labelledby="portfolio-title">
    <h2 id="portfolio-title">我的持仓</h2>
    <dl className="portfolio-values">
      <div><dt>累计投入</dt><dd>{formatMoney(totals.paid)}</dd></div>
      <div><dt>累计赎回</dt><dd>{formatMoney(totals.proceeds)}</dd></div>
      <div><dt>参考市值</dt><dd>{formatMoney(totals.marketValue)}</dd></div>
      <div><dt>累计收益</dt><dd className={profitTone(totals.profit)}>{formatMoney(totals.profit, true)}</dd></div>
    </dl>
    <p className="muted">累计收益 = 参考市值 + 累计赎回到账 − 累计投入。市值按各基金最新已公布净值计算，暂不计分红或份额折算。</p>
    {totals.pending > 0 && <p className="muted">{totals.pending} 笔待确认，暂不计入以上金额。</p>}
    {totals.marketValue === null && <p className="muted">部分持仓缺少可用净值，暂不显示市值和总收益。</p>}
  </section>
}

interface LedgerPanelProps {
  id: string
  open: boolean
  code: string
  available: boolean
  trades: readonly Trade[]
  position: Position
  onRecord: (trade: Trade) => Promise<boolean>
  onRemove: (id: string) => Promise<boolean>
}

export function LedgerPanel({ id, open, code, available, trades, position, onRecord, onRemove }: LedgerPanelProps) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [navDate, setNavDate] = useState(() => beijingDay(Date.now()))
  const [quantity, setQuantity] = useState('')
  const [fee, setFee] = useState('')
  const [override, setOverride] = useState('')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError('')
    setFeedback('')
    const base = { code, navDate, fee: fee.trim() || '0' }
    try {
      const trade = createTrade(side === 'buy'
        ? { ...base, side, paid: quantity.trim(), confirmedShares: override.trim() || null }
        : { ...base, side, shares: quantity.trim(), confirmedProceeds: override.trim() || null })
      if (!await onRecord(trade)) {
        setError('未能保存记录，请查看页面提示。')
        return
      }
      setQuantity('')
      setFee('')
      setOverride('')
      setFeedback('已记录。公布对应日期的净值后会同步到持仓。')
    } catch (cause) {
      setError(cause instanceof LedgerError ? cause.message : '暂时无法保存记录。')
    } finally { savingRef.current = false; setSaving(false) }
  }

  return <section id={id} className="ledger-panel" hidden={!open} aria-label="持仓记账">
    {available ? <>
      <p className="muted">可赎回 {formatShares(position.available)} 份。这里只记录人民币交易，不会提交实际订单。</p>
      <form className="trade-form" data-ledger-draft={Boolean(quantity.trim() || fee.trim() || override.trim())} onSubmit={submit}>
        <label>类型
          <select value={side} onChange={event => {
            setSide(event.target.value === 'sell' ? 'sell' : 'buy')
            setQuantity(''); setFee(''); setOverride(''); setError(''); setFeedback('')
          }}>
            <option value="buy">加仓（买入）</option><option value="sell">减仓（赎回）</option>
          </select>
        </label>
        <label>确认净值日<input type="date" required value={navDate} onChange={event => setNavDate(event.target.value)} /></label>
        <label>{side === 'buy' ? '实际支付（元，含手续费）' : '赎回份额（份）'}
          <input inputMode="decimal" required maxLength={18} placeholder="0.00" value={quantity}
            onChange={event => setQuantity(event.target.value)} />
        </label>
        <label>手续费（元，可选）<input inputMode="decimal" maxLength={15} placeholder="0.00" value={fee}
          onChange={event => setFee(event.target.value)} /></label>
        <label>{side === 'buy' ? '已确认份额（可选）' : '实际到账（元，可选）'}
          <input inputMode="decimal" maxLength={18} value={override} onChange={event => setOverride(event.target.value)} />
        </label>
        <button className="secondary" disabled={saving}>{side === 'buy' ? '记录加仓' : '记录减仓'}</button>
      </form>
      <p className="muted">确认净值日以交易回单为准，不一定是下单日。未填确认份额或到账金额时，按正式净值和手续费推算。</p>
      {error && <p className="notice" role="alert">{error}</p>}
      <p className="live-message" role="status">{feedback}</p>
    </> : <p className="muted">该基金暂不支持按单位净值记账。货币基金收益和外币份额不能按人民币净值计入。</p>}
    {trades.length > 0 && <ul className="trade-list" aria-label="交易记录">
      {[...trades].reverse().map(trade => {
        const amounts = settleAmounts(trade)
        const action = trade.side === 'buy' ? '加仓' : '减仓'
        return <li key={trade.id}>
          <div>
            <strong>{action} · <time dateTime={trade.navDate}>{trade.navDate}</time></strong>
            <p className="muted">{trade.side === 'buy' ? `实付 ¥${trade.paid}` : `赎回 ${trade.shares} 份`}
              {amounts ? (trade.side === 'buy'
                ? ` · 入账 ${formatShares(amounts.shares)} 份` : ` · 到账 ${formatMoney(amounts.proceeds)}`)
                : ' · 待确认'}{trade.unitNav && ` · 确认净值 ${trade.unitNav}`}</p>
          </div>
          <button type="button" className="quiet danger" aria-label={`删除${trade.navDate}${action}记录`}
            onClick={() => {
              if (window.confirm(`删除 ${trade.navDate} 的这笔${action}记账？这不会影响实际交易。`)) {
                void onRemove(trade.id).then(removed => { if (!removed) setError('无法删除记录，请查看页面提示。') })
              }
            }}>删除</button>
        </li>
      })}
    </ul>}
  </section>
}
