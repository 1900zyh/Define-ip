import { AppWindow, ArrowRightLeft, Cable, FileText, Globe2, ChevronDown, Server, Settings2, ShieldCheck, Wallet, Zap, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import type { PageKey } from '../types'

const groups: { label: string; items: { key: PageKey; label: string; icon: LucideIcon }[] }[] = [
  {
    label: '工作区',
    items: [
      { key: 'quick', label: '快捷浏览器', icon: Zap },
      { key: 'browsers', label: '浏览器', icon: AppWindow },
      { key: 'wallet', label: '钱包', icon: Wallet },
    ],
  },
  {
    label: '网络资源',
    items: [
      { key: 'servers', label: '服务器', icon: Server },
      { key: 'proxies', label: '代理', icon: Globe2 },
      { key: 'tor', label: 'Tor 网络', icon: ShieldCheck },
      { key: 'routes', label: '链路', icon: Cable },
      { key: 'forwards', label: '转发', icon: ArrowRightLeft },
    ],
  },
  {
    label: '应用',
    items: [
      { key: 'logs', label: '日志', icon: FileText },
      { key: 'settings', label: '设置', icon: Settings2 },
    ],
  },
]

interface SidebarProps {
  page: PageKey
  onNavigate: (page: PageKey) => void
}

export function Sidebar({ page, onNavigate }: SidebarProps) {
  const [expanded, setExpanded] = useState(true)
  const [workspace, network, utilities] = groups
  const containsPage = network.items.some(item => item.key === page)
  function renderItems(group: typeof workspace) {
    return group.items.map(item => (
      <button key={item.key} type="button" className={page === item.key ? 'nav-item active' : 'nav-item'}
        aria-current={page === item.key ? 'page' : undefined} onClick={() => onNavigate(item.key)}>
        <item.icon size={20} strokeWidth={1.8} className="nav-icon" aria-hidden="true" />
        <span className="nav-label">{item.label}</span>
      </button>
    ))
  }
  return (
    <aside className="sidebar">
      <nav className="nav" aria-label="主导航">
        <div className="nav-main">
          <div className="nav-group" role="group" aria-label={workspace.label}>
            <div className="nav-group-label" aria-hidden="true">{workspace.label}</div>
            {renderItems(workspace)}
          </div>
          <div className="nav-group" role="group" aria-label={network.label}>
            <button type="button" className="nav-group-label nav-toggle" aria-expanded={expanded}
              aria-controls="network-links" onClick={() => setExpanded(value => !value)}>
              {network.label}{!expanded && containsPage && ' · 当前'}<ChevronDown size={16} aria-hidden="true" />
            </button>
            <div id="network-links" hidden={!expanded}>{renderItems(network)}</div>
          </div>
        </div>
        <div className="nav-group nav-utilities" role="group" aria-label={utilities.label}>{renderItems(utilities)}</div>
      </nav>
    </aside>
  )
}
