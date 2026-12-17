import { useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'

export function Updates() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | undefined>()
  const [checking, setChecking] = useState(false)
  const [applying, setApplying] = useState(false)
  const [message, setMessage] = useState('')
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onRegisteredSW: (_url, sw) => setRegistration(sw),
    onRegisterError: () => setMessage('更新服务暂时无法启动。'),
  })

  async function check() {
    if (!registration) return
    setChecking(true)
    setMessage('')
    try {
      if (!registration.waiting) await registration.update()
      if (registration.waiting) setNeedRefresh(true)
      setMessage('已检查。如有新版，将显示更新提示。')
    } catch {
      setMessage('检查失败，请检查网络后重试。')
    } finally {
      setChecking(false)
    }
  }

  async function apply() {
    setApplying(true)
    setMessage('')
    try {
      await updateServiceWorker(true)
    } catch {
      setMessage('无法应用更新，请稍后重试。')
    } finally {
      setApplying(false)
    }
  }

  return <footer className="app-footer">
    <div className="footer-line">
      <span>知微基金 · 版本 <span className="fund-code">{__APP_VERSION__}</span></span>
      <button type="button" className="quiet" disabled={!registration || checking} onClick={() => void check()}>
        {checking ? '检查中…' : '检查更新'}
      </button>
    </div>
    <p role="status" className="live-message">{message}</p>
    {needRefresh && <section className="update-prompt" aria-label="应用更新">
      <p role="status"><strong>有新版本可用</strong><br /><span className="muted">更新后将重新载入页面。</span></p>
      <div className="action-row">
        <button type="button" className="secondary" disabled={applying}
          onClick={() => setNeedRefresh(false)}>稍后</button>
        <button type="button" className="primary" disabled={applying} onClick={() => void apply()}>立即更新</button>
      </div>
    </section>}
  </footer>
}
