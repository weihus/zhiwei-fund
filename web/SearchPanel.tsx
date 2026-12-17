import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { FundSummary } from '../src/providers/types.ts'
import { searchFunds } from './api.ts'

const ADDED_NOTICE_MS = 2500
type SearchMessage = { text: string; kind: 'success' | 'error' }

interface SearchPanelProps {
  groupName: string
  codes: ReadonlySet<string>
  onAdd: (fund: FundSummary) => Promise<boolean>
}

export function SearchPanel({ groupName, codes, onAdd }: SearchPanelProps) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<FundSummary[] | null>(null)
  const [message, setMessage] = useState<SearchMessage | null>(null)
  const [loading, setLoading] = useState(false)
  const [addingCode, setAddingCode] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (message?.kind !== 'success') return
    const timer = window.setTimeout(() => setMessage(current => current === message ? null : current), ADDED_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [message])

  function changeQuery(value: string) {
    revision.current++
    active.current?.abort()
    active.current = null
    setQuery(value)
    setResult(null)
    setMessage(null)
    setLoading(false)
  }

  async function add(fund: FundSummary, restoreFocus: boolean) {
    if (addingCode !== null || codes.has(fund.code)) return
    const startedAt = revision.current
    setAddingCode(fund.code)
    try {
      if (!await onAdd(fund) || revision.current !== startedAt) return
      changeQuery('')
      setMessage({ kind: 'success', text: `已添加 ${fund.name}` })
      if (restoreFocus) input.current?.focus()
    } catch {
      if (revision.current === startedAt) setMessage({ kind: 'error', text: '暂时无法添加基金，请稍后重试。' })
    } finally {
      setAddingCode(null)
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = query.trim()
    if (!trimmed) return
    revision.current++
    active.current?.abort()
    const request = new AbortController()
    active.current = request
    setResult(null)
    setMessage(null)
    setLoading(true)
    try {
      const items = await searchFunds(trimmed, request.signal)
      if (!request.signal.aborted) setResult(items)
    } catch {
      if (!request.signal.aborted) setMessage({ kind: 'error', text: '暂时无法搜索基金，请稍后重试。' })
    } finally {
      if (!request.signal.aborted) setLoading(false)
    }
  }

  return <div className="list-search">
    <form role="search" aria-label="搜索基金" className="list-search-form" onSubmit={search}>
      <input ref={input} type="search" aria-label="基金名称或代码" placeholder="搜索基金名称或代码"
        maxLength={64} value={query} onChange={event => changeQuery(event.target.value)} />
      <button className="secondary" disabled={!query.trim()}>搜索</button>
    </form>
    <p className="live-message" role="status">{loading ? '正在搜索…' : message?.text ?? (result?.length === 0 ? '没有找到匹配的基金。' : '')}</p>
    {result && result.length > 0 && <div className="search-matches">
      <p className="muted search-note">添加至「{groupName}」</p>
      <ul className="search-results">
        {result.map(fund => <li key={fund.code}>
          <div><strong>{fund.name}</strong><p className="muted">{fund.code}{fund.type && ` · ${fund.type}`}</p></div>
          <button type="button" className="secondary" aria-label={`添加 ${fund.name}`} disabled={codes.has(fund.code) || addingCode !== null}
            onClick={event => { void add(fund, event.detail === 0) }}>
            {codes.has(fund.code) ? '已添加' : addingCode === fund.code ? '添加中…' : '添加'}
          </button>
        </li>)}
      </ul>
    </div>}
  </div>
}
