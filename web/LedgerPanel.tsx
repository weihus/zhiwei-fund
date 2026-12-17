import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { beijingDay } from '../src/estimate-time.ts'
import {
  LedgerError, createOpeningHolding, createTrade, editOpeningHolding, formatMoney, formatRate,
  formatShares, formatUnitCost, portfolio, settleAmounts,
} from './ledger.ts'
import type { OpeningCost, OpeningHolding, Position, Trade, ValuationMode } from './ledger.ts'

function profitTone(value: bigint | null): string {
  return value === null || value === 0n ? '' : value > 0n ? 'positive' : 'negative'
}

export function PortfolioPanel({ positions, mode, onModeChange }: {
  positions: readonly Position[]; mode: ValuationMode; onModeChange: (mode: ValuationMode) => void
}) {
  const totals = portfolio(positions)
  const { pricing } = totals
  const estimateMode = mode === 'estimate'
  const marketLabel = estimateMode ? '盘中参考市值' : '已公布市值'
  const coverage = estimateMode
    ? `${pricing.estimate} 只按今日估算，${pricing.published} 只用已公布净值补充。`
    : '仅按已公布净值计价，不使用盘中估算。'
  return <section className="panel portfolio" aria-labelledby="portfolio-title">
    <div className="portfolio-heading">
      <h2 id="portfolio-title">我的持仓</h2>
      <div className="valuation-mode" role="group" aria-label="持仓计价口径">
        <button type="button" aria-pressed={estimateMode} onClick={() => onModeChange('estimate')}>今日估算</button>
        <button type="button" aria-pressed={!estimateMode} onClick={() => onModeChange('published')}>已公布</button>
      </div>
    </div>
    <dl className="portfolio-values">
      <div><dt>剩余持仓成本</dt><dd>{formatMoney(totals.holdingCost)}</dd></div>
      <div><dt>{marketLabel}</dt><dd>{formatMoney(totals.marketValue)}</dd></div>
      <div><dt>总持有收益</dt><dd className={profitTone(totals.holdingProfit)}>{formatMoney(totals.holdingProfit, true)}</dd></div>
      <div><dt>总持有收益率</dt><dd className={profitTone(totals.holdingRate)}>{formatRate(totals.holdingRate)}</dd></div>
    </dl>
    <p className="muted">{coverage} 持有收益不含已赎回收益。
      {totals.profit !== totals.holdingProfit && `本口径累计收益（含赎回）${formatMoney(totals.profit, true)}。`}</p>
    {totals.pending > 0 && <p className="muted">{totals.pending} 笔待确认，暂不计入以上金额。</p>}
    {pricing.missing > 0 && <p className="muted">{pricing.missing} 只持仓缺少可用净值，暂不显示合计市值和收益。</p>}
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
  onEditOpening: (original: OpeningHolding, replacement: OpeningHolding) => Promise<boolean>
  onRemove: (id: string) => Promise<boolean>
}

export function LedgerPanel({ id, open, code, available, trades, position, onRecord, onEditOpening, onRemove }: LedgerPanelProps) {
  const [side, setSide] = useState<Trade['side']>('buy')
  const [navDate, setNavDate] = useState(() => beijingDay(Date.now()))
  const [quantity, setQuantity] = useState('')
  const [openingCost, setOpeningCost] = useState('')
  const [costMode, setCostMode] = useState<'unit' | 'total'>('unit')
  const [editing, setEditing] = useState<OpeningHolding | null>(null)
  const [fee, setFee] = useState('')
  const [override, setOverride] = useState('')
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const openingSharesRef = useRef<HTMLInputElement>(null)
  const isOpening = side === 'opening'
  const openingBlocked = isOpening && editing === null && trades.length > 0
  const { valuation } = position

  function resetFields() {
    setEditing(null)
    setQuantity(''); setOpeningCost(''); setCostMode('unit'); setFee(''); setOverride('')
  }

  function beginEdit(trade: OpeningHolding) {
    setSide('opening')
    setEditing(trade)
    setQuantity(trade.shares)
    setCostMode(trade.unitCost === undefined ? 'total' : 'unit')
    setOpeningCost(trade.unitCost ?? trade.cost ?? '')
    setFee(''); setOverride(''); setError(''); setFeedback('')
  }

  useEffect(() => {
    if (editing) openingSharesRef.current?.focus()
  }, [editing])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (savingRef.current || openingBlocked) return
    savingRef.current = true
    setSaving(true)
    setError('')
    setFeedback('')
    try {
      let saved: boolean
      if (side === 'opening') {
        const cost: OpeningCost = costMode === 'unit' ? { unitCost: openingCost } : { cost: openingCost }
        saved = editing
          ? await onEditOpening(editing, editOpeningHolding(editing, quantity, cost))
          : await onRecord(createOpeningHolding(code, quantity, cost))
      } else {
        const base = { code, navDate, fee: fee.trim() || '0' }
        saved = await onRecord(createTrade(side === 'buy'
          ? { ...base, side, paid: quantity.trim(), confirmedShares: override.trim() || null }
          : { ...base, side, shares: quantity.trim(), confirmedProceeds: override.trim() || null }))
      }
      if (!saved) {
        setError('未能保存记录，请查看页面提示。')
        return
      }
      resetFields()
      if (side === 'opening') {
        setSide('buy')
        setFeedback(editing ? '已修改期初持仓，并重新计算持仓成本和收益。' : '已录入期初持仓，份额和成本已计入持仓。')
      } else setFeedback('已记录。公布对应日期的净值后会同步到持仓。')
    } catch (cause) {
      setError(cause instanceof LedgerError ? cause.message : '暂时无法保存记录。')
    } finally { savingRef.current = false; setSaving(false) }
  }

  return <section id={id} className="ledger-panel" hidden={!open} aria-label="持仓记账">
    {position.shares > 0n && <p className="muted ledger-valuation">{valuation ? <>
      {valuation.source === 'estimate' ? '估算市值' : '已公布市值'} {formatMoney(position.marketValue)} · 计价净值 {valuation.unitNav} ·{' '}
      <time dateTime={valuation.asOf}>{valuation.asOf.slice(0, 16).replace('T', ' ')}</time>
    </> : '暂无可用净值，无法计算这只基金的市值。'}</p>}
    {available || editing ? <>
      <p className="muted">可赎回 {formatShares(position.available)} 份。
        {position.shares > 0n && `单位成本 ${formatUnitCost(position.unitCost)}/份。`}这里只记录人民币交易，不会提交实际订单。</p>
      <form className="trade-form" data-ledger-draft={Boolean(editing || quantity.trim() || openingCost.trim() || fee.trim() || override.trim())} onSubmit={submit}>
        <label>类型
          <select value={side} onChange={event => {
            setSide(event.target.value as Trade['side'])
            resetFields(); setError(''); setFeedback('')
          }}>
            <option value="buy">加仓（买入）</option>
            <option value="sell">减仓（赎回）</option>
            <option value="opening">录入已有持仓</option>
          </select>
        </label>
        {isOpening ? <>
          <label>当前持有份额（份）
            <input ref={openingSharesRef} inputMode="decimal" required maxLength={18} value={quantity} disabled={openingBlocked}
              onChange={event => setQuantity(event.target.value)} />
          </label>
          <label>成本录入方式
            <select value={costMode} disabled={openingBlocked} onChange={event => {
              setCostMode(event.target.value === 'total' ? 'total' : 'unit')
              setOpeningCost('')
            }}>
              <option value="unit">按单位成本</option>
              <option value="total">按持仓总成本</option>
            </select>
          </label>
          <label>{costMode === 'unit' ? '单位成本（元/份）' : '持仓总成本（元）'}
            <input inputMode="decimal" required maxLength={costMode === 'unit' ? 17 : 15}
              placeholder={costMode === 'unit' ? '0.0000' : '0.00'} value={openingCost} disabled={openingBlocked}
              onChange={event => setOpeningCost(event.target.value)} />
          </label>
        </> : <>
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
        </>}
        <button className="secondary" disabled={saving || openingBlocked}>
          {editing ? '保存修改' : isOpening ? '保存期初持仓' : side === 'buy' ? '记录加仓' : '记录减仓'}
        </button>
        {editing && <button type="button" className="quiet" disabled={saving} onClick={() => {
          setSide('buy'); resetFields(); setError(''); setFeedback('')
        }}>取消修改</button>}
      </form>
      {isOpening ? <p className="muted">{editing ? '正在修改原有期初持仓，不会新增一笔记录。' : openingBlocked
        ? '这只基金已有记账记录，不能再录入期初持仓；已有期初持仓可在下方修改。'
        : '填写平台已确认的份额及成本，不需要买入日期。不计入待确认买入，也不重复录入已反映在持仓中的历史交易。'}</p>
        : <p className="muted">确认净值日以交易回单为准，不一定是下单日。未填确认份额或到账金额时，按正式净值和手续费推算。</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <p className="live-message" role="status">{feedback}</p>
    </> : <p className="muted">该基金暂不支持按单位净值记账。货币基金收益和外币份额不能按人民币净值计入。</p>}
    {trades.length > 0 && <ul className="trade-list" aria-label="交易记录">
      {[...trades].reverse().map(trade => {
        const amounts = settleAmounts(trade)
        const opening = trade.side === 'opening'
        const action = opening ? '期初持仓' : trade.side === 'buy' ? '加仓' : '减仓'
        const dateTime = opening ? trade.recordedAt : trade.navDate
        const date = opening ? beijingDay(Date.parse(trade.recordedAt)) : trade.navDate
        return <li key={trade.id}>
          <div>
            <strong>{action} · {opening && '录入于 '}<time dateTime={dateTime}>{date}</time></strong>
            {opening ? <p className="muted">{formatShares(amounts?.shares ?? 0n)} 份 · 总成本 {formatMoney(amounts?.paid ?? null)}
              {trade.unitCost !== undefined && ` · 单位成本 ¥${trade.unitCost}/份`}</p>
              : <p className="muted">{trade.side === 'buy' ? `实付 ¥${trade.paid}` : `赎回 ${trade.shares} 份`}
                {amounts ? (trade.side === 'buy'
                  ? ` · 入账 ${formatShares(amounts.shares)} 份` : ` · 到账 ${formatMoney(amounts.proceeds)}`)
                  : ' · 待确认'}{trade.unitNav && ` · 确认净值 ${trade.unitNav}`}</p>}
          </div>
          <div className="action-row trade-actions">
            {opening && <button type="button" className="quiet" aria-label="修改期初持仓" disabled={saving}
              onClick={() => beginEdit(trade)}>修改</button>}
            <button type="button" className="quiet danger" aria-label={`删除${date}${action}记录`}
              onClick={() => {
                if (window.confirm(`删除 ${date} 的这笔${action}记账？这不会影响实际交易。`)) {
                  void onRemove(trade.id).then(removed => { if (!removed) setError('无法删除记录，请查看页面提示。') })
                }
              }}>删除</button>
          </div>
        </li>
      })}
    </ul>}
  </section>
}
