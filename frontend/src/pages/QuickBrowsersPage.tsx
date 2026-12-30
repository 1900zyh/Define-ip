import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowRightLeft, Plus, RefreshCw, Search, Settings2, X, Globe2 } from 'lucide-react'
import { useModalFocusTrap } from '../components/useModalFocusTrap'
import { useSearchShortcut } from '../hooks/useSearchShortcut'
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

const filters = { all: '全部', running: '已打开', idle: '未打开', attention: '需处理' }
type Filter = keyof typeof filters
type Panel = { mode: 'create' } | { mode: 'bind'; id: string; name: string } |
  { mode: 'change'; name: string; binding: QuickBinding }

export function QuickBrowsersPage({ browsers, proxies, routes, windows, pending, loading,
  discoverPorts, discoverNodes, onStart, onExit, onWhitelist, onManage }: QuickBrowsersPageProps) {
  const [nodeMode, setNodeMode] = useState(true)
  const [search, setSearch] = useState('')
  const [nodes, setNodes] = useState<QuickNode[]>([])
  const [nodeError, setNodeError] = useState('')
  const [selected, setSelected] = useState<string>()
  const [panel, setPanel] = useState<Panel>()
  const editing = panel?.mode === 'change' ? panel.binding : undefined
  const bindingNew = panel?.mode === 'bind' ? panel : undefined
  const [filter, setFilter] = useState<Filter>('all')
  const searchField = useSearchShortcut()
  const opener = useRef<HTMLElement | null>(null)
  const [launchError, setLaunchError] = useState('')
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
    setLaunchError('')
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
  const counts = { all: rows.length, running: 0, idle: 0, attention: 0 }
  const displayRows = rows.filter(({ browser, label, proxy, route }) => {
    const saved = browser.nodeId ? byID.get(browser.nodeId) : undefined
    const running = windows[browser.id] === 'open'
    const attention = browser.status === 'failed' || (!browser.routeId && !running) ||
      (!!browser.nodeId && !scanning && !saved)
    counts[running ? 'running' : 'idle']++
    if (attention) counts.attention++
    if (filter === 'attention' && !attention) return false
    if ((filter === 'running' && !running) || (filter === 'idle' && running)) return false
    return !query || [label, browser.name, route, proxy?.port, browser.nodePort, saved?.name, saved && countryName(saved.country)]
      .some(value => String(value ?? '').toLocaleLowerCase().includes(query))
  })
  const filtered = !!query || filter !== 'all'
  const matches = rows.filter(row => row.browser.name.trim().toLowerCase() === name.toLowerCase())
  const match = matches[0]
  const busy = (browser: BrowserView) => pending.has(browser.id) || windows[browser.id] === 'starting' ||
    (starting?.id ? starting.id === browser.id : starting?.name === browser.name.trim().toLowerCase())
  const rebind = editing && match?.browser.id === editing.browserId && match.browser.routeId === editing.routeId &&
    ('nodeId' in editing ? match.browser.nodeId === editing.nodeId : match.proxy?.port === editing.port)
  const sameTarget = nodeMode ? node && match?.browser.nodeId === node.id : match?.proxy?.port === port
  const missingNode = editing ? '原节点已失效，请重新选择地区和节点。' : '请选择可用节点，或切换到本机端口。'
  const conflict = nodeMode && !node ? scanning ? '' : nodeError || missingNode
    : !nodeMode && !port ? '请输入 1 到 65535 之间的单个端口号。'
    : bindingNew && (match?.browser.id !== bindingNew.id || match.browser.routeId) ? '原浏览器已变化，请关闭面板后重新选择。'
    : editing && !rebind ? '原绑定已变化，请取消后重新选择。'
    : matches.length > 1 ? '有多个同名浏览器，请使用其他名称。'
    : match?.browser.routeId && !sameTarget && !rebind ? '同名浏览器已绑定其他线路，请改名或从列表菜单选择「换节点」。'
    : match && (!sameTarget || !!editing) && windows[match.browser.id] ? '请先关闭该浏览器窗口，再更换线路。' : ''
  const waiting = scanning && (nodeMode || chosen === undefined)
  const target = nodeMode ? node && { nodeId: node.id, routeId: match?.browser.routeId, previousPort: match?.proxy?.port } : port
  const formBusy = Boolean((starting && !starting.id) || (match && busy(match.browser)))
  const canStart = !waiting && !starting && !formBusy && !conflict

  function openPanel(next: Panel, trigger: HTMLElement) {
    if (launching.current) return
    opener.current = trigger
    setNodeMode(true)
    setChosen(undefined)
    setSelected(next.mode === 'change' && 'nodeId' in next.binding ? next.binding.nodeId : nodes[0]?.id)
    setCustomName(next.mode === 'create' ? undefined : next.name)
    setLaunchError('')
    setPanel(next)
  }

  function closePanel() {
    setPanel(undefined)
    const trigger = opener.current
    opener.current = null
    requestAnimationFrame(() => {
      const next = trigger?.isConnected && !trigger.matches(':disabled') ? trigger : searchField.current
      next?.focus({ preventScroll: true })
    })
  }
  const { ref: form, onKeyDown } = useModalFocusTrap<HTMLFormElement>(closePanel, !!panel, !starting)
  const panelTitle = editing ? '更换节点' : bindingNew ? '绑定浏览器' : '新建浏览器'
  const submitLabel = editing ? '换节点并启动' : match ? (match.browser.routeId ? '打开已有浏览器' : '绑定并启动') : '创建并启动'

  function changeMode(useNodes: boolean) {
    if (useNodes === nodeMode) return
    setNodeMode(useNodes)
    setLaunchError('')
  }

  async function launch(target: number | NodeChoice, browser?: BrowserView) {
    if (launching.current || !target) return
    launching.current = true
    setLaunchError('')
    const targetName = browser?.name ?? name
    if (panel) form.current?.focus({ preventScroll: true })
    setStarting({ id: browser?.id, name: targetName.toLowerCase() })
    try {
      const opened = await onStart(target, targetName, browser?.id)
      if (opened && panel) closePanel()
    } catch (err) {
      const message = err instanceof Error ? err.message : '启动浏览器失败'
      if (panel) setLaunchError(message)
      else notify(message, 'error', { title: targetName })
    } finally {
      launching.current = false
      setStarting(undefined)
    }
  }

  const hint = editing ? '仅更换这个浏览器的节点，保留已有资料。'
    : match ? (match.browser.routeId ? '名称和线路与已有浏览器一致，将沿用原有资料。' : '绑定所选出口，保留这个浏览器的已有资料。')
    : nodeMode ? '启动时自动分配端口。地区来自节点名称，实际出口可在列表中检测。'
    : '使用本机代理端口，自动创建对应的代理和链路。'
  // The list always describes the default source, independent of unsubmitted form changes.
  const primary = nodes.filter(item => item.source === sources[0])
  const overview = scanning ? '正在读取节点…' : primary.length ? new Set(primary.map(item => item.country)).size + ' 个地区 · ' + primary.length + ' 个节点' : '未发现节点，可使用本机端口'

  return <>
    <DesktopWorkspace className="quick-browsers" title="快捷浏览器" description={overview}
      loading={loading} loadingLabel="正在加载浏览器…" toolbar={<>
        <button type="button" className="btn btn-secondary qb-reload" title="刷新节点和端口" aria-label="刷新节点和端口"
          aria-busy={scanning} disabled={scanning || !!starting} onClick={refresh}>
          {scanning ? spinner : <RefreshCw size={18} aria-hidden="true" />}
        </button>
        <button className="btn btn-primary qb-create" aria-haspopup="dialog" disabled={loading || !!starting}
          onClick={event => openPanel({ mode: 'create' }, event.currentTarget)}><Plus size={19} aria-hidden="true" />新建浏览器</button>
        <div className="qb-heading">
          <div className="qb-filters" role="group" aria-label="按状态筛选">
            {(Object.keys(filters) as Filter[]).map(key => <button key={key} type="button" aria-pressed={filter === key}
              title={key === 'attention' ? '连接失败、未绑定或节点失效' : undefined} onClick={() => setFilter(key)}>
              {filters[key]}<span>{counts[key]}</span>
            </button>)}
          </div>
          <div className="qb-search"><Search size={18} aria-hidden="true" />
            <input ref={searchField} type="search" aria-label="搜索浏览器" placeholder="搜索名称、地区或节点" value={search}
              onChange={event => setSearch(event.target.value)} onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) setSearch('')
              }} />
            {search ? <button type="button" aria-label="清除浏览器搜索" onClick={() => { setSearch(''); searchField.current?.focus() }}>
              <X size={16} aria-hidden="true" /></button> : <kbd>Ctrl+F</kbd>}
          </div>
        </div>
      </>}>
      <section className="qb-library" aria-label="我的浏览器">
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
            const action = unbound ? '绑定' : active ? '切换' : '启动'
            const locked = unbound ? active : !!browser.nodeId && !saved
            const rowTarget = browser.nodeId ? { nodeId: browser.nodeId, routeId } : proxy?.port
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
              <td>{browser.nodeId && (!active || browser.status !== 'connected') ? '连接后可检测' : binding ? <ExitCheck expected={saved?.country} key={JSON.stringify([routeId, proxy?.id, proxy?.port, browser.nodePort, browser.nodeId])}
                binding={binding} label={label} onExit={onExit} /> : '—'}</td>
              <td><div className="qb-actions">
                {(binding || unbound) && <button className="btn btn-secondary btn-small" aria-label={action + ' · ' + label}
                  title={unbound && active ? '请先关闭浏览器窗口' : locked ? '请重新选择可用节点或端口' : undefined}
                  disabled={opening || !!starting || locked} aria-busy={opening}
                  onClick={event => {
                    if (unbound) openPanel({ mode: 'bind', id, name: browser.name }, event.currentTarget)
                    else if (rowTarget) void launch(rowTarget, browser)
                  }}>
                  {opening ? spinner : <Icon name={unbound ? 'chain' : active ? 'external' : 'play'} size={16} />}{opening ? '启动中' : action}
                </button>}
                <RowActions name={label} actions={[
                  ...(binding && !active ? [{
                    label: '换节点', icon: ArrowRightLeft, disabled: opening || !!starting,
                    focusAfterSelect: () => form.current?.querySelector<HTMLSelectElement>('select[aria-label="国家或地区"]:enabled') ?? form.current,
                    onSelect: (trigger: HTMLButtonElement) => openPanel({ mode: 'change', binding, name: browser.name }, trigger),
                  }] : []),
                  { label: '管理', icon: Settings2, onSelect: () => onManage(id) },
                ]} />
              </div></td>
            </tr>
          })}</tbody>
        </table> : <div className="desktop-empty">
          <div className="qb-illustration" aria-hidden="true"><Icon name="browser" size={58} strokeWidth={1.35} /><Icon name="plus" size={27} /></div>
          <strong>{filtered ? '没有找到匹配的浏览器' : '创建第一个独立浏览器'}</strong>
          <span>{filtered ? '试试其他名称、地区、节点或状态。' : '选择节点或本机端口，每个浏览器单独保存登录和浏览资料。'}</span>
          {filtered ? <button className="btn btn-secondary" onClick={() => { setSearch(''); setFilter('all'); searchField.current?.focus() }}>清除筛选</button>
            : <button className="btn btn-primary" onClick={event => openPanel({ mode: 'create' }, event.currentTarget)}><Plus size={18} />新建浏览器</button>}
        </div>}
        {rows.length > 0 && <div className="qb-policy"><Icon name="shield" size={17} />新浏览器默认开启域名白名单。手动检测出口时，将通过当前链路访问 Cloudflare。</div>}
      </section>
    </DesktopWorkspace>
    {panel && <div className="qb-overlay" onMouseDown={event => {
      if (event.target === event.currentTarget && !starting) closePanel()
    }}>
      <form ref={form} className={'qb-form' + (nodeMode ? ' qb-nodes' : '')} role="dialog" aria-modal="true"
        aria-label={panelTitle} tabIndex={-1} onKeyDown={event => { if (!event.nativeEvent.isComposing) onKeyDown(event) }} onChange={() => setLaunchError('')}
        onSubmit={event => { event.preventDefault(); if (canStart && target) void launch(target, match?.browser) }}>
        <header className="qb-form-heading">
          <div><h2>{panelTitle}</h2>
            {panel.mode !== 'create' && <p title={panel.name}>{panel.name}</p>}
          </div>
          <button type="button" className="btn" aria-label="关闭面板" disabled={!!starting} onClick={closePanel}><X size={20} /></button>
        </header>
        <div className="qb-fields scroll-area">
          {!editing && <div className="qb-modes" role="group" aria-label="接入方式">
            <button type="button" className="btn" disabled={!!starting} aria-pressed={nodeMode} onClick={() => changeMode(true)}><Globe2 size={17} />国家 / 节点</button>
            <button type="button" className="btn" disabled={!!starting} aria-pressed={!nodeMode} onClick={() => changeMode(false)}><Icon name="server" size={17} />本机端口</button>
          </div>}
          <div className="qb-scan">
            <span className="qb-state qb-discovery" role="status" data-state={scanning ? 'starting' : (nodeMode ? nodes.length : ports.includes(port)) ? 'connected' : 'unbound'}>
              {scanning ? '正在检测 FlClash' : nodeMode ? nodes.length ? countries.size + ' 个地区 · ' + visible.length + ' 个节点' : '未发现节点'
                : ports.includes(port) ? 'FlClash 端口可用' : chosen !== undefined ? '端口待验证' : '未发现可用端口'}
            </span>
            <button type="button" className="btn btn-secondary qb-refresh" aria-busy={scanning} disabled={scanning || !!starting} onClick={refresh}>
              {scanning ? spinner : <Icon name="refresh" size={17} />}{nodeMode ? '刷新节点' : '刷新端口'}
            </button>
          </div>
          {nodeMode && sources.length > 0 && <label className="qb-source">节点来源
            <select aria-label="节点来源" value={source} disabled={waiting || !!starting}
              onChange={event => setSelected(nodes.find(item => item.source === event.target.value)?.id)}>
              {sources.map((id, i) => <option value={id} key={id}>{i === 0 ? 'FlClash 当前配置' : '本地配置 ' + (i + 1)}</option>)}
            </select>
          </label>}
          {nodeMode ? <>
            <label className="field"><span><b className="qb-step" aria-hidden="true">1</b>国家或地区</span>
              <select data-autofocus aria-label="国家或地区" value={node?.country ?? '-'} disabled={!nodes.length || waiting || !!starting}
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
              {ports.length ? ports.map(value => <button type="button" className="btn" key={value} disabled={!!starting} aria-pressed={value === port}
                onClick={() => setChosen(String(value))}>{value === port && <Icon name="check" size={17} />}{value}</button>)
                : <span>{scanning ? '正在查找本机端口…' : scanError || '请启动 FlClash 后刷新，或在下方手动输入端口。'}</span>}
            </div>
            <label className="field qb-port">
              <span>本机 SOCKS5 端口</span>
              <span className="qb-input"><bdi aria-hidden="true">127.0.0.1</bdi>
                <input aria-label="本机 SOCKS5 端口" inputMode="numeric" autoComplete="off" placeholder="1–65535"
                  disabled={!!starting} value={raw} aria-invalid={!port} onChange={event => setChosen(event.target.value)} />
              </span>
            </label>
          </>}
          {panel.mode === 'create' && <label className="field">
            <span>{nodeMode && <b className="qb-step" aria-hidden="true">3</b>}浏览器名称</span>
            <span className="qb-input"><Icon name="browser" size={20} />
              <input aria-label="浏览器名称" autoComplete="off" disabled={!!starting} placeholder={defaultName} value={customName ?? defaultName}
                onChange={event => setCustomName(event.target.value)} onBlur={() => { if (!customName?.trim()) setCustomName(undefined) }} />
            </span>
          </label>}
          <div className="qb-notes" role={conflict ? 'alert' : 'status'}>
            <Icon name={conflict ? 'warning' : 'info'} size={17} />{conflict || hint}
          </div>
        </div>
        <footer className="qb-submit">
          {launchError && <div role="alert">{launchError}</div>}
          <button type="button" className="btn btn-secondary" disabled={!!starting} onClick={closePanel}>取消</button>
          <button type="submit" className="btn btn-primary" disabled={!canStart} aria-busy={formBusy}>
            {formBusy ? <>{spinner}启动中…</> : <>{submitLabel}<ArrowRight size={18} aria-hidden="true" /></>}
          </button>
        </footer>
      </form>
    </div>}
  </>
}
