import { useState } from 'react'
import type { Watchlist } from './watchlist.ts'
import { createPair, makeRecovery, recoveryCode } from './sync/client.ts'
import type { Challenge, Recovery } from './sync/client.ts'
import { pairQrPath } from './sync/pairQr.ts'
import { useVaultSync } from './sync/useVaultSync.ts'

type EmailFlow = 'enroll' | 'recover'
type Version = { version: number; createdAt: number }

function counts(data: Watchlist | null): string {
  return data === null ? '本机数据暂无法读取' : `${data.funds.length} 只基金、${data.groups.length} 个分组、${data.trades.length} 笔记账`
}

function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `zhiwei-vault-${new Date().toISOString().slice(0, 10)}.json`
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

function Qr({ link }: { link: string }) {
  try {
    return <svg className="sync-qr" viewBox="0 0 57 57" role="img" aria-label="扫码连接另一台设备" shapeRendering="crispEdges">
      <path fill="#fff" d="M0 0h57v57H0z" /><path fill="#111" d={pairQrPath(link)} />
    </svg>
  } catch { return <p className="muted">链接较长，请使用下方文本配对。</p> }
}

export function SyncPanel({ list, initialPair, onLedger }: {
  list: Watchlist | null; initialPair: string; onLedger: (value: Watchlist) => void
}) {
  const vm = useVaultSync(list, onLedger)
  const [open, setOpen] = useState(Boolean(initialPair))
  const [setup, setSetup] = useState<{ recovery: Recovery; rotate: boolean } | null>(null)
  const [saved, setSaved] = useState(false)
  const [pairInput, setPairInput] = useState(initialPair)
  const [invite, setInvite] = useState<{ link: string; expiresAt: number; token: string } | null>(null)
  const [recoverInput, setRecoverInput] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [fileCode, setFileCode] = useState('')
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [email, setEmail] = useState('')
  const [consent, setConsent] = useState(false)
  const [emailCode, setEmailCode] = useState('')
  const [challenge, setChallenge] = useState<{ value: Challenge; kind: EmailFlow; token: string | null } | null>(null)

  const binding = vm.binding
  const status = vm.proposal ? '待确认' : vm.busy ? '同步中' : vm.pending ? '有未上传改动' : binding ? '已连接' : '仅此设备'
  const disabled = vm.busy || Boolean(vm.proposal) || !vm.supported || vm.interrupted
  const onlineAvailable = Boolean(vm.capabilities?.sync) && !disabled
  const currentInvite = invite && invite.token === binding?.deviceToken ? invite : null
  const kind: EmailFlow = binding ? 'enroll' : 'recover'
  const activeChallenge = challenge?.kind === kind && challenge.token === (binding?.deviceToken ?? null) ? challenge : null

  function run(task: () => Promise<void>) { void vm.act(task) }
  function prepare(rotate: boolean) {
    setSetup({ recovery: rotate && binding ? makeRecovery(binding.vaultId, binding.dataKey) : makeRecovery(), rotate })
    setSaved(false)
  }

  async function finishSetup() {
    if (!setup || !saved) return
    if (setup.rotate) await vm.rotateRecovery(setup.recovery)
    else await vm.enable(setup.recovery)
    setSetup(null)
  }

  return <details className="panel sync-panel" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><strong>跨设备同步与恢复</strong><span className="muted">{status}</span></summary>
    <div className="sync-content">
      {!vm.supported && <p className="muted">当前浏览器不具备安全同步所需的能力，仍可在本机记账。</p>}
      {vm.supported && vm.capabilities && !vm.capabilities.sync && <p className="muted">本站尚未配置云同步。本机数据仍正常保存。</p>}
      {vm.interrupted && <div className="notice" role="alert">
        上次恢复中断，已暂停自动同步。原始数据的保护副本仍在本机。
        <button type="button" className="secondary" disabled={vm.busy} onClick={() => run(vm.disconnect)}>解除中断的绑定</button>
      </div>}
      {vm.error && <p role="alert" className="notice">{vm.error}</p>}
      <p role="status" className="live-message">{vm.notice}</p>
      {vm.proposal && <section className="sync-subsection" aria-label="确认账本版本">
        <strong>{vm.proposal.label}</strong>
        <p>本机：{counts(vm.proposal.local.data)}</p><p>待恢复：{counts(vm.proposal.incoming)}</p>
        <p className="muted">不会自动合并或重复添加交易。确认替换前会保留本机保护副本。</p>
        <div className="action-row">
          <button type="button" className="primary" disabled={vm.busy} onClick={() => run(() => vm.choose(true))}>
            {vm.proposal.kind === 'cloud' ? '使用云端账本' : '确认恢复这份账本'}
          </button>
          <button type="button" className="secondary" disabled={vm.busy || (vm.proposal.kind === 'cloud' && !vm.proposal.local.data)}
            onClick={() => run(() => vm.choose(false))}>
            {vm.proposal.kind === 'cloud' ? '用本机账本更新云端' : '取消恢复'}
          </button>
        </div>
      </section>}
      {binding ? <>
        <p>最近同步：<time dateTime={new Date(binding.lastSynced).toISOString()}>{new Date(binding.lastSynced).toLocaleString()}</time></p>
        <p className="muted">未成功同步的记录只能从仍存的设备或其备份找回。</p>
        <div className="action-row">
          <button type="button" className="secondary" disabled={!onlineAvailable} onClick={() => run(vm.sync)}>立即同步</button>
          <button type="button" className="secondary" disabled={!onlineAvailable} onClick={() => run(async () => {
            setInvite({ ...await createPair(binding), token: binding.deviceToken })
          })}>连接另一台设备</button>
          <button type="button" className="quiet" disabled={!onlineAvailable} onClick={() => prepare(true)}>更新恢复码</button>
        </div>
        {currentInvite && <div className="sync-subsection">
          <Qr link={currentInvite.link} />
          <label>配对链接<input readOnly value={currentInvite.link} onFocus={event => event.currentTarget.select()} /></label>
          <p className="muted">仅供自己的设备使用，一次有效，{new Date(currentInvite.expiresAt).toLocaleTimeString()} 到期。若系统相机打开了普通浏览器，可在目标 PWA 中粘贴此链接。</p>
          <div className="action-row">
            <button type="button" className="secondary" onClick={() => run(async () => { await navigator.clipboard.writeText(currentInvite.link) })}>复制配对链接</button>
            <button type="button" className="quiet" onClick={() => setInvite(null)}>隐藏</button>
          </div>
        </div>}
      </> : <>
        <p className="muted">不登录也能记账。启用后，账本在本机加密再上传。</p>
        <button type="button" className="primary" disabled={!onlineAvailable} onClick={() => prepare(false)}>启用加密同步</button>
        <form className="sync-form" onSubmit={event => { event.preventDefault(); run(async () => { await vm.pair(pairInput); setPairInput('') }) }}>
          <label>配对链接<input type="text" autoComplete="off" value={pairInput} onChange={event => setPairInput(event.target.value)} /></label>
          <button className="secondary" disabled={!onlineAvailable || !pairInput.trim()}>连接已有账本</button>
        </form>
        <form className="sync-form" onSubmit={event => { event.preventDefault(); run(async () => { await vm.recover(recoverInput); setRecoverInput('') }) }}>
          <label>恢复码<input type="password" autoComplete="off" value={recoverInput} onChange={event => setRecoverInput(event.target.value)} /></label>
          <button className="secondary" disabled={!onlineAvailable || !recoverInput.trim()}>用恢复码恢复</button>
        </form>
      </>}
      {setup && <section className="sync-subsection" aria-label="保存恢复码">
        <p>{setup.rotate ? '保存新恢复码后再更新。旧恢复码不能再从云端恢复，但仍可打开同一账本的加密备份。' : '把恢复码保存到这台设备之外，例如密码管理器。代码不需要背下来。'}</p>
        <label>新的恢复码<input readOnly value={recoveryCode(setup.recovery)} onFocus={event => event.currentTarget.select()} /></label>
        <div className="action-row">
          <button type="button" className="secondary" onClick={() => run(async () => { await navigator.clipboard.writeText(recoveryCode(setup.recovery)) })}>复制恢复码</button>
          <label><input type="checkbox" checked={saved} onChange={event => setSaved(event.target.checked)} /> 我已在设备之外保存</label>
          <button type="button" className="primary" disabled={!saved || !onlineAvailable} onClick={() => run(finishSetup)}>确认保存</button>
          <button type="button" className="quiet" onClick={() => { setSetup(null); setSaved(false) }}>取消</button>
        </div>
      </section>}
      <details className="sync-subsection">
        <summary>备份与历史版本</summary>
        <div className="action-row">
          {binding && <>
            <button type="button" className="secondary" disabled={disabled} onClick={() => run(async () => download(await vm.backupText()))}>导出加密备份</button>
            <button type="button" className="quiet" disabled={disabled} onClick={() => run(async () => download(await vm.backupText(true)))}>导出保护副本</button>
            <button type="button" className="secondary" disabled={!onlineAvailable} onClick={() => run(async () => setVersions(await vm.versions()))}>查看云端版本</button>
          </>}
          <button type="button" className="quiet" disabled={disabled} onClick={() => run(vm.viewProtectionCopy)}>查看本机保护副本</button>
        </div>
        {versions && binding && <ul className="sync-versions">
          {versions.map(version => <li key={version.version}>#{version.version} · {new Date(version.createdAt).toLocaleString()}
            <button type="button" className="quiet" disabled={!onlineAvailable} onClick={() => run(() => vm.viewRevision(version.version))}>预览恢复</button>
          </li>)}
        </ul>}
        <form className="sync-form" onSubmit={event => {
          event.preventDefault()
          if (!file) return
          run(async () => {
            if (file.size > 300 * 1024) throw new Error('备份文件超过大小上限。')
            await vm.importText(await file.text(), fileCode)
            setFileCode('')
          })
        }}>
          <label>加密备份文件<input type="file" accept=".json,application/json" onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
          <label>备份对应的恢复码<input type="password" autoComplete="off" value={fileCode} onChange={event => setFileCode(event.target.value)} /></label>
          <button className="secondary" disabled={disabled || !file || !fileCode.trim()}>打开加密备份</button>
        </form>
      </details>
      <details className="sync-subsection">
        <summary>可选邮箱找回</summary>
        <p className="muted">开启后，服务端能在验证邮箱后协助解锁；有权访问邮箱的人可找回账本。平时不用登录。关闭后仍可使用恢复码。</p>
        {binding?.email && <div className="action-row"><span>{binding.email}</span>
          <button type="button" className="quiet danger" disabled={disabled} onClick={() => run(vm.disableEmail)}>关闭邮箱找回</button>
        </div>}
        {!vm.capabilities?.email ? <p className="muted">此环境尚未配置邮箱找回。不影响本机、配对和恢复码。</p> : <>
          <form className="sync-form" onSubmit={event => {
            event.preventDefault()
            run(async () => {
              setChallenge({ kind, token: binding?.deviceToken ?? null, value: await vm.startEmail(email.trim(), kind, consent) })
              setEmailCode('')
            })
          }}>
            <label>邮箱<input type="email" required value={email} onChange={event => { setEmail(event.target.value); setChallenge(null) }} /></label>
            {binding && <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /> 同意服务端协助解锁</label>}
            <button className="secondary" disabled={disabled || (kind === 'enroll' && !consent)}>发送验证码</button>
          </form>
          {activeChallenge && <form className="sync-form" onSubmit={event => {
            event.preventDefault()
            run(async () => { await vm.verifyEmail(kind, activeChallenge.value, emailCode); setChallenge(null); setEmailCode(''); setEmail(''); setConsent(false) })
          }}>
            <p className="muted">符合条件的邮箱会收到一次性验证码，10 分钟内有效。</p>
            <label>邮箱验证码<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={emailCode} onChange={event => setEmailCode(event.target.value)} /></label>
            <button className="secondary" disabled={disabled}>{kind === 'enroll' ? '验证并开启' : '验证并恢复'}</button>
          </form>}
        </>}
      </details>
      {binding && <div className="action-row">
        <button type="button" className="quiet danger" disabled={!onlineAvailable} onClick={() => {
          if (window.confirm('撤销其他设备和未使用的配对链接？其他设备上的本机副本不会删除。')) run(vm.revokeOthers)
        }}>撤销其他设备</button>
        <button type="button" className="quiet" disabled={disabled} onClick={() => {
          if (window.confirm('解除本机绑定？本机账本和已有云端版本仍会保留。')) run(vm.disconnect)
        }}>断开本机</button>
      </div>}
    </div>
  </details>
}
