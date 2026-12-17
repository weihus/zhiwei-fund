import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { beijingDay } from '../src/estimate-time.ts'
import { FundRow } from './FundRow.tsx'
import { PortfolioPanel } from './LedgerPanel.tsx'
import { SearchPanel } from './SearchPanel.tsx'
import { SyncPanel } from './SyncPanel.tsx'
import { JOURNAL_KEY, ledgerLock } from './sync/storage.ts'
import { position, settleTrades } from './ledger.ts'
import type { Trade, TradeNav, ValuationMode } from './ledger.ts'
import { LOADING_QUOTE, useFundQuotes, usePendingNav } from './market.ts'
import { orderByChange } from './order.ts'
import type { SortMode } from './order.ts'
import { Updates } from './Updates.tsx'
import {
  WATCHLIST_KEY, WatchlistError, addFund, loadWatchlist, moveFund, recordTrade, removeFund, removeGroup,
  removeTrade, reorderFund, saveWatchlist, setGroup, updateOpeningHolding,
} from './watchlist.ts'
import type { Group, Watchlist } from './watchlist.ts'

const ALL = 'all'
const FUND_VIEW_KEY = 'zhiwei-fund:list-view'
type FundView = 'compact' | 'detailed'

function initialFundView(): FundView {
  try { return window.localStorage.getItem(FUND_VIEW_KEY) === 'detailed' ? 'detailed' : 'compact' }
  catch { return 'compact' }
}

function storageMessage(error: unknown): string {
  return error instanceof WatchlistError ? error.message : '无法访问本地存储，请检查浏览器权限或可用空间。'
}

interface GroupsProps {
  groups: Group[]
  onSave: (name: string, id?: string) => Promise<boolean>
  onDelete: (id: string) => void
}

function GroupManager({ groups, onSave, onDelete }: GroupsProps) {
  const [editing, setEditing] = useState<string>()
  const [name, setName] = useState('')

  function reset() {
    setEditing(undefined)
    setName('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (await onSave(name, editing)) reset()
  }

  return <details className="group-manager">
    <summary>管理分组</summary>
    <form className="inline-form group-form" onSubmit={save}>
      <input aria-label={editing ? '新分组名' : '分组名'} placeholder={editing ? '输入新分组名' : '新建分组'}
        maxLength={24} required value={name} onChange={event => setName(event.target.value)} />
      <button className="secondary" disabled={!name.trim()}>{editing ? '保存名称' : '新建'}</button>
      {editing && <button type="button" className="quiet" onClick={reset}>取消</button>}
    </form>
    {groups.length > 0 && <>
      <p className="muted">删除分组时，组内基金会移到「未分组」。</p>
      <ul className="group-list">
        {groups.map(group => <li key={group.id}>
          <strong>{group.name}</strong>
          <div className="action-row">
            <button type="button" className="quiet" aria-label={`重命名分组 ${group.name}`} onClick={() => {
              setEditing(group.id)
              setName(group.name)
            }}>重命名</button>
            <button type="button" className="quiet danger" aria-label={`删除分组 ${group.name}`} onClick={() => {
              if (editing === group.id) reset()
              onDelete(group.id)
            }}>删除</button>
          </div>
        </li>)}
      </ul>
    </>}
  </details>
}

export function App({ initialPair = '' }: { initialPair?: string }) {
  const [list, setList] = useState<Watchlist | null>(null)
  const [notice, setNotice] = useState('')
  const [groupFilter, setGroupFilter] = useState<string | null>(ALL)
  const [refresh, setRefresh] = useState(0)
  const [sort, setSort] = useState<SortMode>('custom')
  const [valuationMode, setValuationMode] = useState<ValuationMode>('estimate')
  const [fundView, setFundView] = useState<FundView>(initialFundView)
  const [detailOverrides, setDetailOverrides] = useState<Set<string>>(() => new Set())
  const [reordering, setReordering] = useState(false)
  const quotes = useFundQuotes(list?.funds ?? [], refresh)

  useEffect(() => {
    function read() {
      try {
        void ledgerLock(() => loadWatchlist(window.localStorage)).then(next => { setList(next); setNotice('') }, error => {
          setList(null); setNotice(storageMessage(error))
        })
      } catch (error) {
        setList(null)
        setNotice(storageMessage(error))
      }
    }
    function sync(event: StorageEvent) {
      if (event.key === WATCHLIST_KEY || event.key === null) read()
    }
    read()
    window.addEventListener('storage', sync)
    function refreshWhenVisible() {
      if (document.visibilityState === 'visible') setRefresh(previous => previous + 1)
    }
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.removeEventListener('storage', sync)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [])

  const change = useCallback(async (update: (previous: Watchlist) => Watchlist, clearNotice = true): Promise<boolean> => {
    try {
      await ledgerLock(() => {
        const storage = window.localStorage
        if (storage.getItem(JOURNAL_KEY)) throw new WatchlistError('上次恢复中断，请先解除同步绑定后继续记账。')
        const current = loadWatchlist(storage)
        const next = update(current)
        if (next !== current) saveWatchlist(storage, next)
        setList(next)
        if (clearNotice) setNotice('')
      })
      return true
    } catch (error) {
      setNotice(storageMessage(error))
      return false
    }
  }, [])

  const syncTrades = useCallback((values: TradeNav[]) => {
    void change(previous => {
      const trades = settleTrades(previous.trades, values)
      return trades === previous.trades ? previous : { ...previous, trades }
    }, false)
  }, [change])
  usePendingNav(list?.trades ?? [], refresh, syncTrades)

  function changeFundView(next: FundView) {
    setFundView(next)
    setDetailOverrides(new Set())
    try { window.localStorage.setItem(FUND_VIEW_KEY, next) }
    catch { /* Still switch views when browser storage is unavailable. */ }
  }

  function toggleFundDetails(code: string) {
    setDetailOverrides(previous => {
      const next = new Set(previous)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  const selectedGroup = list?.groups.find(group => group.id === groupFilter)
  const filter = groupFilter === null ? null : selectedGroup?.id ?? ALL
  const inGroup = list?.funds.filter(fund => filter === ALL || fund.groupId === filter) ?? []
  const visible = orderByChange(inGroup, quotes, sort)
  const fundTrades = new Map<string, Trade[]>()
  for (const trade of list?.trades ?? []) {
    const existing = fundTrades.get(trade.code)
    if (existing) existing.push(trade)
    else fundTrades.set(trade.code, [trade])
  }
  const today = beijingDay(Date.now())
  const positions = new Map((list?.funds ?? []).map(fund => {
    const quote = quotes[fund.code]
    return [fund.code, position(fundTrades.get(fund.code) ?? [], quote?.nav, {
      mode: valuationMode, estimate: quote?.estimate?.estimate, today,
    })] as const
  }))

  return <div className="app-shell">
    <header className="app-header">
      <div className="app-brand">
        <img width="26" height="26" src="/icons/icon.svg" alt="" />
        <h1>知微基金</h1>
      </div>
    </header>
    <main>
      {notice && <p role="alert" className="notice">{notice}</p>}
      {list && <>
        {list.trades.length > 0 && <PortfolioPanel positions={[...positions.values()]} mode={valuationMode} onModeChange={setValuationMode} />}
        <section className="panel watchlist" aria-labelledby="watchlist-heading">
          <div className="watchlist-head">
            <div className="watchlist-title">
              <h2 id="watchlist-heading">我的自选</h2><span className="muted">{visible.length} 只</span>
              {list.funds.length > 0 && <div className="valuation-mode fund-view-switch" role="group" aria-label="基金列表视图">
                <button type="button" aria-pressed={fundView === 'compact'} onClick={() => changeFundView('compact')}>精简</button>
                <button type="button" aria-pressed={fundView === 'detailed'} onClick={() => changeFundView('detailed')}>详细</button>
              </div>}
            </div>
            <SearchPanel groupName={selectedGroup?.name ?? '未分组'} codes={new Set(list.funds.map(fund => fund.code))}
              onAdd={fund => change(previous => addFund(previous, fund, selectedGroup?.id ?? null))} />
            <button type="button" className="secondary quote-refresh" disabled={list.funds.length === 0}
              onClick={() => setRefresh(previous => previous + 1)}>刷新行情</button>
          </div>
          <div className="watchlist-tools">
            <div className="group-filters" role="group" aria-label="按分组查看">
              <button type="button" aria-pressed={filter === ALL} onClick={() => setGroupFilter(ALL)}>全部</button>
              <button type="button" aria-pressed={filter === null} onClick={() => setGroupFilter(null)}>未分组</button>
              {list.groups.map(group => <button key={group.id} type="button" aria-pressed={filter === group.id}
                onClick={() => setGroupFilter(group.id)}>{group.name}</button>)}
            </div>
            {list.funds.length > 0 && <div className="sort-controls">
              <label>排序 <select aria-label="基金排序方式" value={sort} onChange={event => {
                setSort(event.target.value as SortMode)
                setReordering(false)
              }}>
                <option value="custom">默认顺序</option>
                <option value="estimate-desc">今日估算涨跌幅 ↓</option>
                <option value="estimate-asc">今日估算涨跌幅 ↑</option>
                <option value="nav-desc">已公布涨跌幅 ↓</option>
                <option value="nav-asc">已公布涨跌幅 ↑</option>
              </select></label>
              {sort === 'custom' && <button type="button" className="secondary" aria-pressed={reordering}
                disabled={visible.length < 2} onClick={() => setReordering(previous => !previous)}>
                {reordering ? '完成调整' : '调整默认顺序'}
              </button>}
            </div>}
            <GroupManager groups={list.groups} onSave={(name, id) => change(previous => setGroup(previous, name, id))}
              onDelete={id => { void change(previous => removeGroup(previous, id)).then(saved => {
                if (saved) setGroupFilter(previous => previous === id ? null : previous)
              }) }} />
          </div>
          {visible.length > 0 ? <ul className="fund-list">
            {visible.map((fund, index) => <FundRow key={fund.code} fund={fund} groups={list.groups}
              quote={quotes[fund.code] ?? LOADING_QUOTE} trades={fundTrades.get(fund.code) ?? []}
              position={positions.get(fund.code) ?? position([])}
              detailsOpen={(fundView === 'detailed') !== detailOverrides.has(fund.code)}
              onToggleDetails={() => toggleFundDetails(fund.code)} preferPublishedChange={sort.startsWith('nav-')}
              onMove={id => change(previous => moveFund(previous, fund.code, id))}
              onRemove={() => change(previous => removeFund(previous, fund.code))}
              onRecordTrade={trade => change(previous => recordTrade(previous, trade))}
              onEditOpening={(original, replacement) => change(previous => updateOpeningHolding(previous, original, replacement))}
              onRemoveTrade={id => change(previous => removeTrade(previous, id))}
              orderControls={sort === 'custom' && reordering ? {
                up: index > 0 ? () => change(previous => reorderFund(previous, fund.code, visible[index - 1].code)) : undefined,
                down: index + 1 < visible.length ? () => change(previous => reorderFund(previous, fund.code, visible[index + 1].code)) : undefined,
              } : undefined} />)}
          </ul> : <div className="empty-state">
            <strong>{filter === ALL ? '还没有自选基金' : '这个分组暂时为空'}</strong>
            <p className="muted">在上方按名称或代码搜索，添加到自选。</p>
          </div>}
        </section>
      </>}
    </main>
    <SyncPanel list={list} initialPair={initialPair} onLedger={setList} />
    <Updates />
  </div>
}
