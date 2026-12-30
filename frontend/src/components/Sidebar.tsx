import { AppWindow, ArrowRightLeft, Cable, FileText, Globe2, Layers3, Mountain, Server, Settings2, ShieldCheck, Wallet, Zap, type LucideIcon } from 'lucide-react'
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
  return (
    <aside className="sidebar">
      <div className="sidebar-brand"><span className="sidebar-logo"><Mountain size={23} strokeWidth={1.8} aria-hidden="true" /></span><div><strong>Defend IP</strong><span>独立浏览器工作区</span></div></div>
      <nav className="nav" aria-label="主导航">
        <div className="nav-main">{groups.slice(0, 2).map((group) => (
          <div className="nav-group" role="group" aria-label={group.label} key={group.label}>
            <div className="nav-group-label" aria-hidden="true">{group.label}</div>
            {group.items.map((item) => (
              <button
                key={item.key}
                className={`nav-item${page === item.key ? ' active' : ''}`}
                aria-current={page === item.key ? 'page' : undefined}
                onClick={() => onNavigate(item.key)}
              >
                <item.icon size={20} strokeWidth={1.8} className="nav-icon" aria-hidden="true" />
                <span className="nav-label">{item.label}</span>
              </button>
            ))}
          </div>
        ))}</div>
        <div className="nav-group nav-utilities" role="group" aria-label="应用">
          {groups[2].items.map(item => <button key={item.key} className={"nav-item" + (page === item.key ? " active" : "")} aria-current={page === item.key ? 'page' : undefined} onClick={() => onNavigate(item.key)}><item.icon size={20} strokeWidth={1.8} className="nav-icon" aria-hidden="true" /><span className="nav-label">{item.label}</span></button>)}
        </div>
      </nav>
      <div className="sidebar-footer"><Layers3 size={17} aria-hidden="true" /><span>独立资料 · 独立连接</span></div>
    </aside>
  )
}
