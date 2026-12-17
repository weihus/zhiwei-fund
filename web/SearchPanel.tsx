import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { FundSummary } from '../src/providers/types.ts'
import { searchFunds } from './api.ts'

interface SearchPanelProps {
  groupName: string
  codes: ReadonlySet<string>
  onAdd: (fund: FundSummary) => Promise<boolean>
}

export function SearchPanel({ groupName, codes, onAdd }: SearchPanelProps) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<FundSummary[] | null>(null)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  const active = useRef<AbortController | null>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = query.trim()
    if (!trimmed) return
    active.current?.abort()
    const request = new AbortController()
    active.current = request
    setResult(null)
    setMessage('')
    setLoading(true)
    try {
      const items = await searchFunds(trimmed, request.signal)
      if (!request.signal.aborted) setResult(items)
    } catch {
      if (!request.signal.aborted) setMessage('暂时无法搜索基金，请稍后重试。')
    } finally {
      if (!request.signal.aborted) setLoading(false)
    }
  }

  return <div className="list-search">
    <form role="search" aria-label="搜索基金" className="list-search-form" onSubmit={search}>
      <input type="search" aria-label="基金名称或代码" placeholder="搜索基金名称或代码"
        maxLength={64} value={query} onChange={event => setQuery(event.target.value)} />
      <button className="secondary" disabled={!query.trim()}>搜索</button>
    </form>
    <p className="live-message" role="status">{loading ? '正在搜索…' : message || (result?.length === 0 ? '没有找到匹配的基金。' : '')}</p>
    {result && result.length > 0 && <div className="search-matches">
      <p className="muted search-note">添加至「{groupName}」</p>
      <ul className="search-results">
        {result.map(fund => <li key={fund.code}>
          <div><strong>{fund.name}</strong><p className="muted">{fund.code}{fund.type && ` · ${fund.type}`}</p></div>
          <button type="button" className="secondary" aria-label={`添加 ${fund.name}`} disabled={codes.has(fund.code)}
            onClick={() => { void onAdd(fund).then(saved => { if (saved) setMessage(`已添加 ${fund.name}`) }) }}>
            {codes.has(fund.code) ? '已添加' : '添加'}
          </button>
        </li>)}
      </ul>
    </div>}
  </div>
}
