import { useEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, ArrowRight, ArrowRightLeft, CircleDot, Globe2, Search, Settings2, X } from 'lucide-react'
import { RowActions } from '../components/RowActions'
import { BrowserIcon, browserRows } from '../components/BrowserTable'
import { DesktopWorkspace } from '../components/DesktopWorkspace'
import { useNotice } from '../components/Toast'
import type { BrowserWindowState } from '../hooks/useBrowserWindows'
import { Icon } from '../icons'
import type { BrowserView, RouteProxyView, RouteView } from '../types'
import './BrowsersPage.css'
import './quick-browsers.css'

export type QuickNode = { id: string; name: string; country: string; source: string; current: boolean }
export type NodeChoice = { nodeId: string; routeId?: string; previousPort?: number }
export type QuickBinding = { browserId: string; routeId: string } & ({ port: number } | { nodeId: string })

interface QuickBrowsersPageProps {
  browsers: BrowserView[]
  proxies: RouteProxyView[]
  routes: RouteView[]
  windows: Record<string, BrowserWindowState>
  pending: ReadonlySet<string>
  loading: boolean
  discoverPorts: () => Promise<number[]>
  discoverNodes: () => Promise<QuickNode[]>
  onStart: (target: number | NodeChoice, name: string, browserId?: string) => Promise<string>
  onExit: (binding: QuickBinding) => Promise<{ ip: string; country: string }>
  onWhitelist: (binding: QuickBinding, enabled: boolean) => Promise<void>
  onManage: (browserId: string) => void
}

const validPort = (port: number) => Number.isInteger(port) && port > 0 && port <= 65535
const regions = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('zh-CN', { type: 'region', fallback: 'none' }) : undefined
const countryName = (code: string) => code ? regions?.of(code) || code : '其他地区'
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

function ExitCheck({ binding, label, onExit, expected }: Pick<QuickBrowsersPageProps, 'onExit'> & { binding: QuickBinding; label: string; expected?: string }) {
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
      if (expected && expected !== code) setError('与所选地区不符，请更换节点')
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
  discoverPorts, discoverNodes, onStart, onExit, onWhitelist, onManage }: QuickBrowsersPageProps) {
  const [nodeMode, setNodeMode] = useState(true)
  const [search, setSearch] = useState('')
  const [nodes, setNodes] = useState<QuickNode[]>([])
  const [nodeError, setNodeError] = useState('')
  const [selected, setSelected] = useState<string>()
  const [editing, setEditing] = useState<QuickBinding>()
  const form = useRef<HTMLFormElement>(null)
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
    setNodeError('')
    const [catalog, local] = await Promise.allSettled([discoverNodes(), discoverPorts()])
    const next = catalog.status === 'fulfilled' ? catalog.value : []
    setNodes(next)
    setSelected(previous => previous ?? next[0]?.id)
    if (catalog.status === 'rejected') setNodeError(catalog.reason?.message || '读取节点失败')
    setPorts(local.status === 'fulfilled' ? [...new Set(local.value.filter(validPort))] : [])
    if (local.status === 'rejected') setScanError(local.reason?.message || '查找端口失败')
    discovering.current = false
    setScanning(false)
  }
  useEffect(() => { void refresh() }, [])

  // Discovery only changes the automatic choice, never a port the user has entered.
  const raw = chosen ?? String(ports.includes(7890) ? 7890 : ports[0] ?? 7890)
  const port = /^\d{1,5}$/.test(raw) && validPort(Number(raw)) ? Number(raw) : 0
  const byID = useMemo(() => uniqueByID(nodes), [nodes])
  const node = selected ? byID.get(selected) : undefined
  const sources = useMemo(() => [...new Set(nodes.map(item => item.source))], [nodes])
  const source = node?.source ?? sources[0]
  const visible = useMemo(() => nodes.filter(item => item.source === source), [nodes, source])
  const countries = useMemo(() => {
    const groups = new Map<string, QuickNode[]>()
    for (const node of visible) {
      const group = groups.get(node.country) ?? []
      group.push(node)
      groups.set(node.country, group)
    }
    return groups
  }, [visible])
  const group = node ? countries.get(node.country)! : []
  const defaultName = nodeMode ? (node ? countryName(node.country) + '-浏览器-' + (group.indexOf(node) + 1) : '')
    : port ? '浏览器-' + port : ''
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
  const query = search.trim().toLocaleLowerCase()
  const displayRows = useMemo(() => rows.filter(({ browser, label, proxy, route }) => {
    const saved = browser.nodeId ? byID.get(browser.nodeId) : undefined
    return !query || [label, browser.name, route, proxy?.port, saved?.name, saved && countryName(saved.country)].some(value => String(value ?? '').toLocaleLowerCase().includes(query))
  }), [rows, query, byID])
  const openCount = rows.filter(({ browser }) => windows[browser.id] === 'open').length
  const matches = rows.filter(row => row.browser.name.trim().toLowerCase() === name.toLowerCase())
  const match = matches[0]
  const busy = (browser: BrowserView) => pending.has(browser.id) || windows[browser.id] === 'starting' ||
    (starting?.id ? starting.id === browser.id : starting?.name === browser.name.trim().toLowerCase())
  const rebind = editing && match?.browser.id === editing.browserId && match.browser.routeId === editing.routeId &&
    ('nodeId' in editing ? match.browser.nodeId === editing.nodeId : match.proxy?.port === editing.port)
  const sameTarget = nodeMode ? node && match?.browser.nodeId === node.id : match?.proxy?.port === port
  const conflict = nodeMode && !node ? scanning ? '' : nodeError || '请重新选择节点，或切换到本机端口。'
    : !nodeMode && !port ? '请输入 1 到 65535 之间的单个端口号。'
    : editing && !rebind ? '原绑定已变化，请取消后重新选择。'
    : matches.length > 1 ? '有多个同名浏览器，请使用其他名称。'
    : match?.browser.routeId && !sameTarget && !rebind ? '同名浏览器已绑定其他线路，请改名或在下方点击「换节点」。'
    : match && !sameTarget && windows[match.browser.id] ? '请先关闭该浏览器窗口，再更换线路。' : ''
  const waiting = scanning && (nodeMode || chosen === undefined)
  const target = nodeMode ? node && { nodeId: node.id, routeId: match?.browser.routeId, previousPort: match?.proxy?.port } : port
  const formBusy = Boolean((starting && !starting.id) || (match && busy(match.browser)))
  const canStart = !waiting && !starting && !formBusy && !conflict

  function changeMode(useNodes: boolean) {
    setNodeMode(useNodes)
    setEditing(undefined)
    setCustomName(undefined)
  }

  async function launch(target: number | NodeChoice, browser?: BrowserView) {
    if (launching.current || !target) return
    launching.current = true
    const targetName = browser?.name ?? name
    setStarting({ id: browser?.id, name: targetName.toLowerCase() })
    try {
      const opened = await onStart(target, targetName, browser?.id)
      if (opened && editing?.browserId === opened) changeMode(true)
    } catch (err) {
      notify(err instanceof Error ? err.message : '启动浏览器失败', 'error', { title: targetName })
    } finally {
      launching.current = false
      setStarting(undefined)
    }
  }

  const hint = editing ? '将为此浏览器更换节点并保留原有资料，其他浏览器不受影响。'
    : nodeMode ? '启动时自动分配独立端口，关窗后释放。节点名称仅供参考，请点击「检测出口」确认实际地区。'
    : match ? (match.browser.routeId ? '将打开同名浏览器，沿用已有资料。' : '将为同名浏览器绑定所选端口，保留已有资料。')
    : '首次启动会自动创建代理和链路。使用不同名称可创建独立浏览器。'

  return <DesktopWorkspace className="quick-browsers" title="快捷浏览器" description="按节点或本机端口启动独立浏览器。"
    loading={loading} loadingLabel="正在加载浏览器…" toolbar={<>
      <span className="qb-state qb-discovery" role="status" data-state={scanning ? 'starting' : (nodeMode ? nodes.length : ports.includes(port)) ? 'connected' : 'unbound'}>
        {scanning ? '正在检测 FlClash' : nodeMode ? nodes.length ? countries.size + ' 个地区 · ' + visible.length + ' 个节点' : '未发现节点'
          : ports.includes(port) ? 'FlClash 端口可用' : chosen !== undefined ? '端口待验证' : '未发现可用端口'}
      </span>
      <button className="btn btn-secondary qb-refresh" aria-busy={scanning} disabled={scanning || !!starting} onClick={refresh}>
        {scanning ? spinner : <Icon name="refresh" size={17} />}{nodeMode ? '刷新节点' : '刷新端口'}
      </button>
    </>}>
    <div className="qb-overview" aria-label="浏览器概览">
      <div><span className="qb-overview-icon"><AppWindow size={21} aria-hidden="true" /></span><div><span>我的浏览器</span><strong>{rows.length}<small>个实例</small></strong></div></div>
      <div><span className="qb-overview-icon"><CircleDot size={21} aria-hidden="true" /></span><div><span>运行中的窗口</span><strong>{openCount}<small>个窗口</small></strong></div></div>
      <div><span className="qb-overview-icon"><Globe2 size={21} aria-hidden="true" /></span><div><span>当前配置地区</span><strong>{scanning ? '—' : countries.size}<small>{scanning ? '读取中' : '个地区'}</small></strong></div></div>
    </div>
    <form ref={form} className={'qb-form' + (nodeMode ? ' qb-nodes' : '')}
      onSubmit={event => { event.preventDefault(); if (canStart && target) void launch(target, match?.browser) }}>
      <div className="qb-form-heading"><div><h2>{editing ? '为浏览器更换节点' : '开启独立浏览'}</h2><p>选择出口，每个浏览器使用独立资料。</p></div><span className="qb-form-mark"><AppWindow size={22} aria-hidden="true" /></span></div>
      <div className="qb-modes" role="group" aria-label="接入方式">
        <button type="button" className="btn" disabled={!!starting} aria-pressed={nodeMode} onClick={() => changeMode(true)}><Icon name="globe" size={17} />国家 / 节点</button>
        <button type="button" className="btn" disabled={!!starting} aria-pressed={!nodeMode} onClick={() => changeMode(false)}>本机端口</button>
        {nodeMode && sources.length > 0 && <label className="qb-source">节点来源
          <select aria-label="节点来源" value={source} disabled={waiting || !!starting}
            onChange={event => setSelected(nodes.find(item => item.source === event.target.value)?.id)}>
            {sources.map((id, i) => <option value={id} key={id}>{i === 0 ? 'FlClash 当前配置' : '本地配置 ' + (i + 1)}</option>)}
          </select>
        </label>}
        {editing && <button type="button" className="btn" disabled={!!starting} onClick={() => changeMode(true)}>取消换节点</button>}
      </div>
      {nodeMode ? <>
        <label className="field"><span><b className="qb-step" aria-hidden="true">1</b>国家或地区</span>
          <select aria-label="国家或地区" value={node?.country ?? '-'} disabled={!nodes.length || waiting || !!starting}
            onChange={event => setSelected(countries.get(event.target.value)?.[0].id)}>
            {!node && <option disabled value="-">请选择地区</option>}
            {[...countries].map(([code, items]) => <option key={code} value={code}>{countryName(code)}（{items.length}）</option>)}
          </select>
        </label>
        <label className="field"><span><b className="qb-step" aria-hidden="true">2</b>FlClash 节点</span>
          <select aria-label="FlClash 节点" title={node?.name} value={node?.id ?? ''} disabled={!node || waiting || !!starting}
            onChange={event => setSelected(event.target.value)}>
            {!node && <option value="">暂无可选节点</option>}
            {group.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      </> : <>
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
      </>}
      <label className="field">
        <span>{nodeMode && <b className="qb-step" aria-hidden="true">3</b>}浏览器名称</span>
        <span className="qb-input"><Icon name="browser" size={20} />
          <input aria-label="浏览器名称" autoComplete="off" readOnly={!!editing} placeholder={defaultName} value={customName ?? defaultName}
            onChange={event => setCustomName(event.target.value)} onBlur={() => { if (!customName?.trim()) setCustomName(undefined) }} />
        </span>
      </label>
      <button className="btn btn-primary" disabled={!canStart} aria-busy={formBusy}>
        {formBusy ? <>{spinner}启动中…</> : <><ArrowRight size={20} aria-hidden="true" />{editing ? '换节点并启动' : '一键启动'}</>}
      </button>
      <div className="qb-notes" role={conflict ? 'alert' : 'status'}>
        <Icon name={conflict ? 'warning' : 'info'} size={16} />{conflict || hint}
      </div>
    </form>
    <section className="qb-library" aria-label="我的浏览器">
      <header className="qb-heading">
        <h2>我的浏览器 <span>{rows.length}</span></h2>
        <label className="qb-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="搜索浏览器" placeholder="搜索名称、地区或节点" value={search} onChange={event => setSearch(event.target.value)} />{search && <button type="button" aria-label="清除浏览器搜索" onClick={() => setSearch('')}><X size={15} aria-hidden="true" /></button>}</label>
      </header>
      {displayRows.length > 0 ? <table className="desktop-table qb-table" aria-label="已有浏览器">
        <thead><tr>
          <th>浏览器名称</th><th>状态</th><th>节点 / 端口</th><th>域名白名单</th><th>出口 IP / 地区</th><th>操作</th>
        </tr></thead>
        <tbody>{displayRows.map(({ browser, label, route, proxy }) => {
          const { id, routeId } = browser
          const saved = browser.nodeId ? byID.get(browser.nodeId) : undefined
          const binding = browser.nodeId && routeId ? { browserId: id, routeId, nodeId: browser.nodeId }
            : proxy && routeId ? { browserId: id, routeId, port: proxy.port } : undefined
          const unbound = !routeId
          const active = windows[id] === 'open'
          const opening = busy(browser)
          const action = unbound ? '绑定并启动' : active ? '切换' : '启动'
          const locked = unbound ? active || !target || waiting : !!browser.nodeId && !saved
          const rowTarget = browser.nodeId ? { nodeId: browser.nodeId, routeId } : proxy?.port ?? (nodeMode && node ? { nodeId: node.id } : port)
          return <tr key={id}>
            <td><div className="instance-name"><BrowserIcon browser={browser} /><strong title={label}>{label}</strong></div></td>
            <td><ConnectionState browser={browser} active={active} opening={opening} /></td>
            <td title={unbound ? undefined : route}>
              {browser.nodeId ? <div className="qb-endpoint">
                <strong title={saved && (saved.current ? '当前配置' : '本地配置 ' + (sources.indexOf(saved.source) + 1)) + ' · ' + saved.name}>{saved?.name ?? (scanning ? '读取中…' : '节点已失效')}</strong>
                <small>{saved && countryName(saved.country) + ' · '}{active && browser.nodePort ? '端口 ' + browser.nodePort : '自动分配'}</small>
              </div> : proxy ? <span className="mono selectable-text">{proxy.port}</span> : unbound ? '—' : route}
            </td>
            <td>{binding ? <WhitelistSwitch binding={binding} enabled={!browser.disableDomainWhitelist}
              label={label} disabled={opening} onWhitelist={onWhitelist} /> : '—'}</td>
            <td>{browser.nodeId && (!active || browser.status !== 'connected') ? '连接后可检测' : binding ? <ExitCheck expected={saved?.country} key={JSON.stringify([routeId, proxy?.id, proxy?.port, browser.nodePort])}
              binding={binding} label={label} onExit={onExit} /> : '—'}</td>
            <td><div className="qb-actions">
              {(binding || unbound) && <button className="btn btn-secondary btn-small" aria-label={action + ' · ' + label}
                title={unbound && active ? '请先关闭浏览器窗口' : locked ? '请重新选择可用节点或端口' : undefined}
                disabled={opening || !!starting || locked} aria-busy={opening}
                onClick={() => void launch(rowTarget, browser)}>
                {opening ? spinner : <Icon name={unbound ? 'chain' : active ? 'external' : 'play'} size={16} />}{opening ? '启动中' : action}
              </button>}
              <RowActions name={label} actions={[
                ...(binding && !active ? [{ label: '换节点', icon: ArrowRightLeft, disabled: opening || !!starting, focusAfterSelect: () => form.current?.querySelector<HTMLSelectElement>('select[aria-label="国家或地区"]') ?? null, onSelect: () => {
                  setNodeMode(true)
                  setEditing(binding)
                  setCustomName(browser.name)
                  if (saved) setSelected(saved.id)
                  form.current?.scrollIntoView({ block: 'start' })
                } }] : []),
                { label: '管理', icon: Settings2, onSelect: () => onManage(id) },
              ]} />
            </div></td>
          </tr>
        })}</tbody>
      </table> : <div className="desktop-empty">
        <div className="qb-illustration" aria-hidden="true"><Icon name="browser" size={58} strokeWidth={1.35} /><Icon name="plus" size={27} /></div>
        <strong>{query ? '没有找到匹配的浏览器' : '还没有独立浏览器'}</strong><span>{query ? '试试其他名称、地区、节点或端口。' : '选择上方节点或端口，点击「一键启动」即可创建。'}</span>
        {query && <button className="btn btn-secondary" onClick={() => setSearch('')}>清除筛选</button>}
      </div>}
      {rows.length > 0 && <div className="qb-policy"><Icon name="shield" size={17} />新浏览器默认开启域名白名单，出口 IP 需手动检测。检测会通过当前链路访问 Cloudflare。</div>}
    </section>
  </DesktopWorkspace>
}
