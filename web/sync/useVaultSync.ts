import { useEffect, useRef, useState } from 'react'
import { digest, isBox, isKey, randomKey, seal, snapshotContext } from '../../src/sync/crypto.ts'
import { decodeWatchlist, WATCHLIST_KEY } from '../watchlist.ts'
import type { Watchlist } from '../watchlist.ts'
import { api, createPair, getCloud, makeBackup, openBackup, parseRecovery, readPair, redeemPair, SyncApiError } from './client.ts'
import type { Capabilities, Challenge, Cloud, Recovery } from './client.ts'
import { fingerprintLedger, matchesBase } from './fingerprint.ts'
import { BINDING_KEY, JOURNAL_KEY, empty, ledgerLock, localBackup, readBinding, replaceSnapshot, sameBinding, snapshot, storeBinding, supportsSync } from './storage.ts'
import type { Binding, Credentials, Local } from './storage.ts'

type Captured = { rawBinding: string | null; binding: Binding | null; local: Local }
type Proposal = Captured & { kind: 'cloud' | 'history' | 'backup'; incoming: Watchlist; target: Binding | null; label: string }
type Version = { version: number; createdAt: number }

function asBinding(creds: Credentials, cloud: Cloud): Binding {
  return { ...creds, v: 1, version: cloud.version, baseHash: cloud.hash, email: cloud.email, lastSynced: Date.now() }
}

function message(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return '本机存储空间不足，原账本未被替换。'
  return error instanceof Error ? error.message : '同步暂未完成，本机账本已保留。'
}

function safeBinding(): Binding | null {
  try { return readBinding(localStorage) } catch { return null }
}

function needsReset(): boolean {
  try {
    if (localStorage.getItem(JOURNAL_KEY)) return true
    readBinding(localStorage)
    return false
  } catch { return true }
}

export function useVaultSync(list: Watchlist | null, onLedger: (value: Watchlist) => void) {
  const [binding, setBinding] = useState<Binding | null>(safeBinding)
  const [interrupted, setInterrupted] = useState(needsReset)
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(false)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const inFlight = useRef(false)
  const waiting = useRef<Proposal | null>(null)
  const run = useRef<() => void>(() => {})
  const supported = supportsSync()

  function offer(value: Proposal | null) {
    waiting.current = value
    setProposal(value)
  }

  async function act(task: () => Promise<void>): Promise<boolean> {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError('')
    try { await task(); return true }
    catch (failure) { setError(message(failure)); return false }
    finally {
      inFlight.current = false
      setBusy(false)
      setInterrupted(needsReset())
    }
  }

  async function checkConfig() {
    try { setCapabilities(await api<Capabilities>('config')) }
    catch (failure) { setError(message(failure)) }
  }

  async function capture(): Promise<Captured> {
    if (!supported) throw new Error('此浏览器无法安全协调跨标签写入。请使用支持 HTTPS 和 Web Locks 的浏览器。')
    if (localStorage.getItem(JOURNAL_KEY)) throw new Error('上次恢复被中断。请先解除本机绑定，再重新检查账本。')
    const rawBinding = localStorage.getItem(BINDING_KEY)
    const current = readBinding(localStorage)
    const local = await snapshot(localStorage)
    if (!sameBinding(localStorage, rawBinding) || localStorage.getItem(WATCHLIST_KEY) !== local.raw) {
      throw new Error('本机数据刚刚发生变化，请重试。')
    }
    return { rawBinding, binding: current, local }
  }

  async function persistBinding(captured: Captured, value: Binding | null, checkLocal = true) {
    await ledgerLock(() => {
      if (!sameBinding(localStorage, captured.rawBinding) || (checkLocal && localStorage.getItem(WATCHLIST_KEY) !== captured.local.raw)) {
        throw new Error('本机账本或设备绑定发生变化；未覆盖本机数据。')
      }
      storeBinding(localStorage, value)
      setBinding(value)
    })
  }

  async function apply(captured: Captured, data: Watchlist, value: Binding | null, manual: boolean) {
    await ledgerLock(() => {
      if (!manual && document.querySelector('[data-ledger-draft="true"]')) {
        throw new Error('正在录入记账，暂未应用远端版本。')
      }
      replaceSnapshot(localStorage, captured.local.raw, captured.rawBinding, data, value, manual)
      setBinding(value)
      onLedger(data)
    })
  }

  async function enable(recovery: Recovery) {
    const current = await capture()
    if (current.binding || !current.local.data || !current.local.hash) throw new Error('请先解除现有绑定或修复无法读取的本机账本。')
    const creds: Credentials = { vaultId: recovery.vaultId, dataKey: recovery.dataKey, deviceToken: randomKey() }
    const box = await seal(creds.dataKey, snapshotContext(creds.vaultId, 1), current.local.data)
    if (!isBox(box)) throw new Error('账本太大，暂不能同步。')
    const head = await api<{ version: number }>('create', { vaultId: creds.vaultId, recoverHash: await digest(recovery.recoverToken),
      deviceToken: creds.deviceToken, box })
    if (head.version !== 1) throw new Error('云端未确认首个版本。')
    await persistBinding(current, { ...creds, v: 1, version: 1, baseHash: current.local.hash, lastSynced: Date.now(), email: null }, false)
    setNotice('已启用加密同步，并保存首个云端版本。')
  }

  async function connect(creds: Credentials, captured?: Captured) {
    const current = captured ?? await capture()
    const remote = await getCloud(creds)
    const target = asBinding(creds, remote)
    if (current.local.hash === remote.hash) await persistBinding(current, target)
    else if (empty(current.local.data)) await apply(current, remote.data, target, true)
    else {
      offer({ ...current, kind: 'cloud', incoming: remote.data, target, label: '本机和云端都有不同账本，请先选择。' })
      return
    }
    setNotice('已连接并恢复云端账本。')
  }

  async function pair(link: string) {
    const current = await capture()
    await connect(await redeemPair(readPair(link.trim(), location.origin)), current)
  }

  async function recover(code: string) {
    const current = await capture()
    const recovery = parseRecovery(code)
    const grant = await api<{ vaultId: string; deviceToken: string }>('recover', { vaultId: recovery.vaultId, recoverToken: recovery.recoverToken })
    if (grant.vaultId !== recovery.vaultId || !isKey(grant.deviceToken)) throw new Error('无法确认恢复设备。')
    await connect({ ...grant, dataKey: recovery.dataKey }, current)
  }

  async function sync() {
    if (!supported || waiting.current || !navigator.onLine || !safeBinding()) return
    const current = await capture()
    const linked = current.binding
    if (!linked || !current.local.data || !current.local.hash) throw new Error('本机账本无法读取，未上传。')
    async function resolve(remote: Cloud, allowPush: boolean): Promise<void> {
      if (remote.version < linked!.version) throw new Error('云端版本异常，未替换本机账本。')
      const target = asBinding(linked!, remote)
      if (remote.hash === current.local.hash) {
        await persistBinding(current, target)
      } else if (matchesBase(current.local, linked!.baseHash) && remote.version > linked!.version) {
        if (document.querySelector('[data-ledger-draft="true"]')) {
          setNotice('云端有新版本，等本机录入保存或清空后再核对同步。')
          return
        }
        await apply(current, remote.data, target, false)
      } else if (remote.version === linked!.version && matchesBase(remote, linked!.baseHash) && allowPush) {
        const box = await seal(linked!.dataKey, snapshotContext(linked!.vaultId, remote.version + 1), current.local.data)
        if (!isBox(box)) throw new Error('账本太大，暂不能同步。请保留加密备份。')
        await ledgerLock(() => {
          if (!sameBinding(localStorage, current.rawBinding) || localStorage.getItem(WATCHLIST_KEY) !== current.local.raw) {
            throw new Error('本机账本刚刚发生变化，请重试同步。')
          }
        })
        try {
          const committed = await api<{ version: number }>('push', { expectedVersion: remote.version, box }, linked!.deviceToken)
          if (committed.version !== remote.version + 1) throw new Error('云端提交结果异常。')
          await persistBinding(current, { ...target, version: committed.version, baseHash: current.local.hash!, lastSynced: Date.now() }, false)
        } catch (failure) {
          if (failure instanceof SyncApiError && failure.status === 409) return resolve(await getCloud(linked!), false)
          throw failure
        }
      } else {
        offer({ ...current, kind: 'cloud', incoming: remote.data, target, label: '两台设备都有改动。请先选择保留哪一份账本。' })
        return
      }
      setNotice('同步检查完成。')
    }
    await resolve(await getCloud(linked), true)
  }

  run.current = () => { if (safeBinding() && !waiting.current && navigator.onLine) void act(sync) }

  useEffect(() => {
    void checkConfig()
    function update(event: StorageEvent) {
      if (event.key === BINDING_KEY || event.key === JOURNAL_KEY || event.key === null) {
        setBinding(safeBinding())
        setInterrupted(needsReset())
      }
    }
    function refresh() { if (document.visibilityState === 'visible') run.current() }
    window.addEventListener('storage', update)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(refresh, 30_000)
    return () => {
      window.removeEventListener('storage', update)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!binding || !list) { setPending(false); return }
    let active = true
    void fingerprintLedger(list).then(fingerprint => { if (active) setPending(!matchesBase(fingerprint, binding.baseHash)) })
    return () => { active = false }
  }, [list, binding])

  useEffect(() => {
    if (!binding?.deviceToken || proposal) return
    const timer = window.setTimeout(() => { run.current() }, 700)
    return () => window.clearTimeout(timer)
  }, [binding?.deviceToken, list, proposal])

  async function choose(incoming: boolean) {
    const value = waiting.current
    if (!value) return
    if (incoming) {
      await apply(value, value.incoming, value.target, true)
      setNotice(value.kind === 'history' ? '历史账本已恢复到本机，将作为新版本同步。' : '账本已恢复，原本机数据已备份。')
    } else if (value.kind === 'cloud' && value.local.data) {
      await persistBinding(value, value.target)
      setNotice('已选择本机账本；上传前仍会核对云端版本。')
    }
    offer(null)
  }

  async function startEmail(email: string, kind: 'enroll' | 'recover', consent: boolean): Promise<Challenge> {
    const current = await capture()
    if (kind === 'enroll' && !current.binding) throw new Error('请先启用同步，再设置邮箱找回。')
    const browserToken = randomKey()
    const answer = await api<{ challengeId: string; expiresAt: number }>(`email/${kind}/start`,
      { email, consent, browserToken }, kind === 'enroll' ? current.binding?.deviceToken : undefined)
    if (!isKey(answer.challengeId, 16)) throw new Error('验证码服务未确认请求。')
    return { ...answer, browserToken }
  }

  async function verifyEmail(kind: 'enroll' | 'recover', challenge: Challenge, code: string) {
    const current = await capture()
    const payload = { challengeId: challenge.challengeId, browserToken: challenge.browserToken, code: code.trim() }
    if (kind === 'enroll') {
      if (!current.binding) throw new Error('请先启用跨设备同步。')
      await api('email/enroll/verify', { ...payload, dataKey: current.binding.dataKey }, current.binding.deviceToken)
      const cloud = await getCloud(current.binding)
      await persistBinding(current, { ...current.binding, email: cloud.email }, false)
      setNotice('已开启可选邮箱找回。')
      return
    }
    const creds = await api<Credentials>('email/recover/verify', payload)
    if (!isKey(creds.vaultId, 16) || !isKey(creds.dataKey) || !isKey(creds.deviceToken)) throw new Error('邮箱找回的凭据无效。')
    await connect(creds, current)
  }

  async function disableEmail() {
    const current = await capture()
    if (!current.binding) return
    await api('email/disable', {}, current.binding.deviceToken)
    await persistBinding(current, { ...current.binding, email: null }, false)
    setNotice('已关闭邮箱找回，恢复码仍然有效。')
  }

  async function disconnect() {
    const raw = localStorage.getItem(BINDING_KEY)
    const current = safeBinding()
    if (current) await api('devices/disconnect', {}, current.deviceToken).catch(failure => {
      if (!(failure instanceof SyncApiError && failure.status === 401)) throw failure
    })
    await ledgerLock(() => {
      if (localStorage.getItem(BINDING_KEY) !== raw) throw new Error('本机绑定刚刚发生变化，请再检查。')
      storeBinding(localStorage, null)
      localStorage.removeItem(JOURNAL_KEY)
      setInterrupted(false)
      setBinding(null)
      offer(null)
    })
    setNotice('已解除本机绑定，本地账本仍保留。')
  }

  async function revokeOthers() {
    const current = await capture()
    if (!current.binding) return
    await api('devices/revoke-others', {}, current.binding.deviceToken)
    setNotice('其他设备已不能访问云端账本。已有本机副本不会被擦除。')
  }

  async function rotateRecovery(recovery: Recovery): Promise<void> {
    const current = await capture()
    if (!current.binding) throw new Error('请先连接账本。')
    if (recovery.vaultId !== current.binding.vaultId || recovery.dataKey !== current.binding.dataKey) throw new Error('本机绑定已更改。')
    await api('recovery/rotate', { recoverHash: await digest(recovery.recoverToken) }, current.binding.deviceToken)
    setNotice('旧恢复码不能再从云端恢复。请先保管新的恢复码。')
  }

  async function versions(): Promise<Version[]> {
    const current = await capture()
    if (!current.binding) return []
    return (await api<{ versions: Version[] }>('history', {}, current.binding.deviceToken)).versions
  }

  async function viewRevision(version: number) {
    const current = await capture()
    if (!current.binding) return
    const [head, archived] = await Promise.all([getCloud(current.binding), getCloud(current.binding, version)])
    offer({ ...current, kind: 'history', incoming: archived.data, target: asBinding(current.binding, head),
      label: `恢复历史版本 #${version}；确认后会以新版本写入，不丢弃当前本机账本。` })
  }

  async function backupText(protection = false): Promise<string> {
    const current = await capture()
    if (!current.binding) throw new Error('请连接账本后导出，备份需要该账本的恢复码才能打开。')
    const raw = protection ? localBackup(localStorage) : null
    const data = protection ? (raw ? decodeWatchlist(JSON.parse(raw)) : null) : current.local.data
    if (!data) throw new Error(protection ? '本机还没有可导出的保护副本。' : '本机账本无法读取，未导出。')
    return makeBackup(data, current.binding)
  }

  async function importText(text: string, code: string) {
    const current = await capture()
    const recovery = parseRecovery(code)
    const incoming = await openBackup(text, recovery)
    offer({ ...current, kind: 'backup', incoming,
      target: current.binding?.vaultId === recovery.vaultId ? current.binding : null,
      label: '确认后用加密备份恢复本机账本。与现有绑定不是同一本账时，将以本地模式打开。' })
  }

  async function viewProtectionCopy() {
    const current = await capture()
    const stored = localBackup(localStorage)
    if (!stored) throw new Error('本机还没有自动留下的同步保护副本。')
    const incoming = decodeWatchlist(JSON.parse(stored))
    offer({ ...current, kind: 'backup', incoming, target: null,
      label: '恢复本机保护副本；为避免误上传到其他账本，恢复后会解除本机绑定。' })
  }

  return { binding, interrupted, supported, capabilities, busy, pending, error, notice, proposal,
    act, checkConfig, enable, pair, recover, sync, choose, createPair, startEmail, verifyEmail, disableEmail,
    disconnect, revokeOthers, rotateRecovery, versions, viewRevision, backupText, importText, viewProtectionCopy }
}
