import { useEffect, useMemo, useRef, useState } from 'react'
import { BrowserIcon, browserRows } from '../components/BrowserTable'
import { DesktopWorkspace } from '../components/DesktopWorkspace'
import { useNotice } from '../components/Toast'
import type { BrowserWindowState } from '../hooks/useBrowserWindows'
import { Icon } from '../icons'
import type { BrowserView, RouteProxyView, RouteView } from '../types'
import './BrowsersPage.css'
import './quick-browsers.css'

export type QuickBinding = { browserId: string; routeId: string; port: number }

interface QuickBrowsersPageProps {
  browsers: BrowserView[]
  proxies: RouteProxyView[]
  routes: RouteView[]
  windows: Record<string, BrowserWindowState>
  pending: ReadonlySet<string>
  loading: boolean
  discoverPorts: () => Promise<number[]>
  onStart: (port: number, name: string, browserId?: string) => Promise<string>
  onExit: (binding: QuickBinding) => Promise<{ ip: string; country: string }>
  onWhitelist: (binding: QuickBinding, enabled: boolean) => Promise<void>
  onManage: (browserId: string) => void
}

const validPort = (port: number) => Number.isInteger(port) && port > 0 && port <= 65535
const regions = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('zh-CN', { type: 'region', fallback: 'none' }) : undefined
const spinner = <span className="loading-spinner" aria-hidden="true" />

// An ambiguous reference cannot identify a saved endpoint safely.
function uniqueByID<T extends { id: string }>(items: T[]) {
  const byID = new Map<string, T | undefined>()
  for (const item of items) {
    if (item.id) byID.set(item.id, byID.has(item.id) ? undefined : item)
  }
  return byID
}

function localProxy(route: RouteView | undefined, proxies: Map<string, RouteProxyView | undefined>) {
  if (!route || route.error || route.hops?.length !== 1 || route.hops[0].kind !== 'proxy') return
  const proxy = proxies.get(route.hops[0].id)
  if (proxy?.type !== 'socks5' || proxy.host !== '127.0.0.1' || !validPort(proxy.port) ||
    proxy.username || proxy.hasPassword || proxy.upstreamRouteId) return
  const expanded = route.expanded
  if (expanded?.length) {
    const [hop] = expanded
    if (expanded.length !== 1 || hop.kind !== 'proxy' || hop.id !== proxy.id || hop.inserted ||
      (hop.address && hop.address !== proxy.host + ':' + proxy.port)) return
  }
  return proxy
}

function ExitCheck({ binding, label, onExit }: Pick<QuickBrowsersPageProps, 'onExit'> & { binding: QuickBinding; label: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [snapshot, setSnapshot] = useState<{ ip: string; region: string; time: string }>()

  async function check() {
    if (busy) return
    setBusy(true)
    setError('')
    setSnapshot(undefined)
    try {
      const { ip, country } = await onExit(binding)
      const code = country?.toUpperCase()
      const region = /^[A-Z]{2}$/.test(code) ? regions?.of(code) : undefined
      setSnapshot({ ip, region: region || '未知地区', time: new Date().toLocaleTimeString('zh-CN', { hour12: false }) })
    } catch (err) {
      setError(err instanceof Error ? err.message : '出口检测失败')
    } finally {
      setBusy(false)
    }
  }

  return <div className="qb-exit" aria-live="polite">
    {snapshot && <div className="qb-stack">
      <span className="mono selectable-text">{snapshot.ip}</span>
      <small>{snapshot.region} · {snapshot.time} 测得</small>
    </div>}
    <button className="btn btn-secondary btn-small" aria-label={(snapshot ? '重新检测出口 · ' : '检测出口 · ') + label}
      title={snapshot ? '重新检测出口' : '通过当前链路向 Cloudflare 查询出口 IP 和地区'} disabled={busy} aria-busy={busy} onClick={check}>
      {busy ? <>{spinner}检测中</> : snapshot ? <Icon name="refresh" size={16} /> : <><Icon name="globe" size={16} />检测出口</>}
    </button>
    {error && <small role="alert">{error}</small>}
  </div>
}

function WhitelistSwitch({ binding, enabled, label, disabled, onWhitelist }: Pick<QuickBrowsersPageProps, 'onWhitelist'> & {
  binding: QuickBinding; enabled: boolean; label: string; disabled: boolean
}) {
  const [saving, setSaving] = useState(false)
  const notify = useNotice()
  async function toggle() {
    if (saving || disabled) return
    setSaving(true)
    try {
      await onWhitelist(binding, !enabled)
    } catch (err) {
      notify(err instanceof Error ? err.message : '保存域名白名单设置失败', 'error')
    } finally {
      setSaving(false)
    }
  }
  return <button className="qb-switch" role="switch" aria-label={'域名白名单 · ' + label} aria-checked={enabled}
    aria-busy={saving} disabled={disabled || saving} onClick={toggle}>
    <span aria-hidden="true" />{saving ? '保存中' : enabled ? '开启' : '关闭'}
  </button>
}

const routeLabels: Record<string, string> = {
  connected: '已连接', connecting: '连接中', retrying: '重连中', waiting: '等待确认',
  failed: '连接失败', stopped: '未连接', local: '仅本机', unbound: '未绑定',
  starting: '启动中', closed: '未启动',
}

function ConnectionState({ browser, active, opening }: { browser: BrowserView; active: boolean; opening: boolean }) {
  const state = opening ? 'starting' : !browser.routeId ? (active ? 'local' : 'unbound')
    : browser.status === 'failed' ? 'failed' : !active ? 'closed' : browser.status
  return <span className="qb-state" data-state={state} title={state === 'failed' ? browser.error : undefined}>
    {routeLabels[state] ?? '已打开'}
  </span>
}

export function QuickBrowsersPage({ browsers, proxies, routes, windows, pending, loading,
  discoverPorts, onStart, onExit, onWhitelist, onManage }: QuickBrowsersPageProps) {
  const [ports, setPorts] = useState<number[]>([])
  const [scanning, setScanning] = useState(true)
  const [scanError, setScanError] = useState('')
  const discovering = useRef(false)
  const [chosen, setChosen] = useState<string>()
  const [customName, setCustomName] = useState<string>()
  const [starting, setStarting] = useState<{ id?: string; name: string }>()
  const launching = useRef(false)
  const notify = useNotice()

  async function refresh() {
    if (discovering.current) return
    discovering.current = true
    setScanning(true)
    setScanError('')
    try {
      setPorts([...new Set((await discoverPorts()).filter(validPort))])
    } catch (err) {
      setPorts([])
      setScanError(err instanceof Error ? err.message : '查找端口失败')
    } finally {
      discovering.current = false
      setScanning(false)
    }
  }
  useEffect(() => { void refresh() }, [])

  // Discovery only changes the automatic choice, never a port the user has entered.
  const raw = chosen ?? String(ports.includes(7890) ? 7890 : ports[0] ?? 7890)
  const port = /^\d{1,5}$/.test(raw) && validPort(Number(raw)) ? Number(raw) : 0
  const defaultName = port ? '浏览器-' + port : ''
  const name = customName?.trim() || defaultName
  const rows = useMemo(() => {
    const routeByID = uniqueByID(routes)
    const proxyByID = uniqueByID(proxies)
    return browserRows(browsers.filter(browser => !browser.fixedLocal && browser.id !== '__local__'), routes, '')
      .map(row => {
        const route = routeByID.get(row.browser.routeId ?? '')
        return { ...row, route: route?.name || row.browser.routeName || '链路缺失', proxy: localProxy(route, proxyByID) }
      })
  }, [browsers, routes, proxies])
  const matches = rows.filter(row => row.browser.name.trim().toLowerCase() === name.toLowerCase())
  const match = matches[0]
  const busy = (browser: BrowserView) => pending.has(browser.id) || windows[browser.id] === 'starting' ||
    (starting?.id ? starting.id === browser.id : starting?.name === browser.name.trim().toLowerCase())
  const conflict = !port ? '请输入 1 到 65535 之间的单个端口号。'
    : matches.length > 1 ? '有多个同名浏览器，请使用其他名称。'
    : match?.browser.routeId && match.proxy?.port !== port ? '同名浏览器已绑定其他链路或端口，请使用其他名称。'
    : match && !match.browser.routeId && windows[match.browser.id] === 'open' ? '请先关闭同名浏览器窗口，再绑定端口。' : ''
  const waiting = scanning && chosen === undefined
  const formBusy = Boolean((starting && !starting.id) || (match && busy(match.browser)))
  const canStart = !waiting && !starting && !formBusy && !conflict

  async function launch(target: number, browser?: BrowserView) {
    if (launching.current || !target) return
    launching.current = true
    const targetName = browser?.name ?? name
    setStarting({ id: browser?.id, name: targetName.toLowerCase() })
    try {
      await onStart(target, targetName, browser?.id)
    } catch (err) {
      notify(err instanceof Error ? err.message : '启动浏览器失败', 'error', { title: targetName })
    } finally {
      launching.current = false
      setStarting(undefined)
    }
  }

  const hint = match ? (match.browser.routeId ? '将打开同名浏览器，沿用已有资料。' : '将为同名浏览器绑定所选端口，保留已有资料。')
    : '首次启动会自动创建代理和链路。使用不同名称可创建独立浏览器。'

  return <DesktopWorkspace className="quick-browsers" title="快捷浏览器" description="使用本机 SOCKS5 代理启动独立浏览器。"
    loading={loading} loadingLabel="正在加载浏览器…" toolbar={<>
      <span className="qb-state qb-discovery" role="status" data-state={scanning ? 'starting' : ports.includes(port) ? 'connected' : 'unbound'}>
        {scanning ? '正在检测 FlClash' : ports.includes(port) ? 'FlClash 端口可用' : chosen !== undefined ? '端口待验证' : '未发现可用端口'}
      </span>
      <button className="btn btn-secondary qb-refresh" aria-busy={scanning} disabled={scanning} onClick={refresh}>
        {scanning ? spinner : <Icon name="refresh" size={17} />}刷新端口
      </button>
    </>}>
    <form className="qb-form" onSubmit={event => { event.preventDefault(); if (canStart) void launch(port, match?.browser) }}>
      <div className="qb-ports scroll-area" role="group" aria-label="FlClash 可用端口">
        <strong><Icon name="server" size={19} />FlClash 端口</strong>
        {ports.length ? ports.map(value => <button type="button" className="btn" key={value} aria-pressed={value === port}
          onClick={() => setChosen(String(value))}>{value === port && <Icon name="check" size={17} />}{value}</button>)
          : <span>{scanning ? '正在查找本机端口…' : scanError || '请启动 FlClash 后刷新，或在下方手动输入端口。'}</span>}
      </div>
      <label className="field qb-port">
        <span>本机 SOCKS5 端口</span>
        <span className="qb-input"><bdi aria-hidden="true">127.0.0.1</bdi>
          <input aria-label="本机 SOCKS5 端口" inputMode="numeric" autoComplete="off" placeholder="1–65535"
            value={raw} aria-invalid={!port} onChange={event => setChosen(event.target.value)} />
        </span>
      </label>
      <label className="field">
        <span>浏览器名称</span>
        <span className="qb-input"><Icon name="browser" size={20} />
          <input aria-label="浏览器名称" autoComplete="off" placeholder={defaultName} value={customName ?? defaultName}
            onChange={event => setCustomName(event.target.value)} onBlur={() => { if (!customName?.trim()) setCustomName(undefined) }} />
        </span>
      </label>
      <button className="btn btn-primary" disabled={!canStart} aria-busy={formBusy}>
        {formBusy ? <>{spinner}启动中…</> : <><Icon name="play" fill="currentColor" size={21} />一键启动</>}
      </button>
      <div className="qb-notes" role={conflict ? 'alert' : 'status'}>
        <Icon name={conflict ? 'warning' : 'info'} size={16} />{conflict || hint}
      </div>
    </form>
    <section className="qb-library" aria-label="我的浏览器">
      <header className="qb-heading">
        <h2>我的浏览器 <span>{rows.length}</span></h2>
        {rows.length > 0 && <span>点击「检测出口」会通过该链路访问 Cloudflare</span>}
      </header>
      {rows.length > 0 ? <table className="desktop-table qb-table" aria-label="已有浏览器">
        <thead><tr>
          <th>浏览器名称</th><th>状态</th><th>端口 / 链路</th><th>域名白名单</th><th>出口 IP / 地区</th><th>操作</th>
        </tr></thead>
        <tbody>{rows.map(({ browser, label, route, proxy }) => {
          const { id, routeId } = browser
          const binding = proxy && routeId ? { browserId: id, routeId, port: proxy.port } : undefined
          const unbound = !routeId
          const active = windows[id] === 'open'
          const opening = busy(browser)
          const action = unbound ? '绑定并启动' : active ? '切换' : '启动'
          const locked = unbound && (active || !port || waiting)
          return <tr key={id}>
            <td><div className="instance-name"><BrowserIcon browser={browser} /><strong title={label}>{label}</strong></div></td>
            <td><ConnectionState browser={browser} active={active} opening={opening} /></td>
            <td title={unbound ? undefined : route}>
              {proxy ? <span className="mono selectable-text">{proxy.port}</span> : unbound ? '—' : route}
            </td>
            <td>{binding ? <WhitelistSwitch binding={binding} enabled={!browser.disableDomainWhitelist}
              label={label} disabled={opening} onWhitelist={onWhitelist} /> : '—'}</td>
            <td>{binding ? <ExitCheck key={JSON.stringify([routeId, proxy?.id, binding.port])}
              binding={binding} label={label} onExit={onExit} /> : '—'}</td>
            <td><div className="qb-actions">
              {(proxy || unbound) && <button className="btn btn-secondary btn-small" aria-label={action + ' · ' + label}
                title={unbound ? active ? '请先关闭浏览器窗口' : port ? '绑定到端口 ' + port : '请先填写端口' : undefined}
                disabled={opening || !!starting || locked} aria-busy={opening}
                onClick={() => void launch(proxy?.port ?? port, browser)}>
                {opening ? spinner : <Icon name={unbound ? 'chain' : active ? 'external' : 'play'} size={16} />}{opening ? '启动中' : action}
              </button>}
              <button className="btn btn-small" aria-label={'管理 · ' + label} onClick={() => onManage(id)}>管理</button>
            </div></td>
          </tr>
        })}</tbody>
      </table> : <div className="desktop-empty">
        <div className="qb-illustration" aria-hidden="true"><Icon name="browser" size={58} strokeWidth={1.35} /><Icon name="plus" size={27} /></div>
        <strong>还没有独立浏览器</strong><span>选择上方端口，点击「一键启动」即可创建。</span>
      </div>}
      {rows.length > 0 && <div className="qb-policy"><Icon name="shield" size={17} />新浏览器默认开启域名白名单。关闭后，外部访问仍通过绑定的链路。</div>}
    </section>
  </DesktopWorkspace>
}
