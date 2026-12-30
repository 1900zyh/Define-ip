import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { QuickBrowsersPage } from '../src/pages/QuickBrowsersPage'
import { Sidebar } from '../src/components/Sidebar'
import '../src/crystal.css'

export async function run() {
  const root = createRoot(document.getElementById('root'))
  const calls = []
  const nodes = [{ id: 'jp', name: '日本 · 东京 · 测试节点'.repeat(5), country: 'JP', source: 'fixture', current: true }]
  const browsers = [
    { id: 'open', name: '办公浏览器', routeId: 'flnode:jp', nodeId: 'jp', nodePort: 23456, status: 'connected' },
    { id: 'closed', name: '资料浏览器', routeId: 'flnode:jp', nodeId: 'jp', status: 'stopped' },
    { id: 'failed', name: '备用浏览器'.repeat(15), routeId: 'flnode:jp', nodeId: 'jp', status: 'failed', error: '测试连接失败' },
    { id: 'local', name: '未绑定浏览器', localOnly: true },
  ]
  const props = { browsers, routes: [], proxies: [], windows: { open: 'open' }, pending: new Set(), loading: false,
    discoverNodes: async () => nodes, discoverPorts: async () => [7890],
    onStart: async () => { calls.push('start'); return 'unused' }, onExit: async () => { calls.push('exit'); return { ip: '192.0.2.1', country: 'JP' } }, onWhitelist: async () => {}, onManage: () => {},
  }
  const assert = (ok, message) => { if (!ok) throw Error(message) }
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  flushSync(() => root.render(<div className="app">
    <div className="titlebar">布局测试</div>
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <Sidebar page="quick" onNavigate={() => {}} />
      <main className="main" style={{ flex: 1, minWidth: 0 }}><QuickBrowsersPage {...props} /></main>
    </div>
    <div className="statusbar">本地模拟数据</div>
  </div>))
  await new Promise(resolve => setTimeout(resolve, 60))
  await document.fonts.ready
  const metrics = [...document.querySelectorAll('.qb-overview strong')].map(element => element.firstChild.textContent)
  assert(metrics.join(',') === '4,1,1', 'Overview must reflect the actual instance, open window and region counts')
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme
    await frame()
    assert(document.querySelector('select[aria-label="FlClash 节点"]').value === 'jp', 'Node discovery not rendered')
    for (const element of document.querySelectorAll('.qb-form, .qb-modes, .qb-library, .qb-actions, .qb-table td')) {
      assert(element.scrollWidth <= element.clientWidth + 1, `${theme} clipped content in ${element.className || element.tagName}`)
    }
    for (const element of document.querySelectorAll('.qb-table button, .qb-table .qb-state')) {
      const rect = element.getBoundingClientRect()
      const cell = element.closest('td').getBoundingClientRect()
      assert(rect.left >= cell.left && rect.right <= cell.right + 1 && rect.top >= cell.top && rect.bottom <= cell.bottom + 1, 'Action or connection state clipped by table cell')
    }
    const scan = document.querySelector('.quick-browsers .desktop-list-pane')
    scan.scrollTop = scan.scrollHeight
    await frame()
    const last = document.querySelector('.qb-policy').getBoundingClientRect()
    assert(last.bottom <= scan.getBoundingClientRect().bottom + 1, 'Quick list footer unreachable')
    scan.scrollTop = 0
    const utilities = document.querySelector('.nav-utilities').getBoundingClientRect()
    const nav = document.querySelector('.sidebar .nav').getBoundingClientRect()
    assert(utilities.bottom <= nav.bottom + 1 && utilities.top >= nav.top, 'Bottom navigation clipped by the scrolling resource list')
  }
  const field = document.querySelector('input[aria-label="搜索浏览器"]')
  const search = value => flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  search('资料')
  assert(document.querySelectorAll('.qb-table tbody tr').length === 1 && document.querySelector('.instance-name strong').textContent === '资料浏览器', 'Name search lost its matching instance')
  search('东京')
  assert(document.querySelectorAll('.qb-table tbody tr').length === 3, 'Node name search did not use the discovered catalog')
  search('不存在的浏览器')
  assert(!document.querySelector('.qb-table') && document.querySelector('.desktop-empty').textContent.includes('没有找到匹配'), 'Missing filtered empty state')
  flushSync(() => document.querySelector('button[aria-label="清除浏览器搜索"]').click())
  assert(document.querySelectorAll('.qb-table tbody tr').length === 4 && !calls.length, 'Search clearing changed state or initiated an external action')
  root.unmount()
  return [`${innerWidth}×${innerHeight} 浅深主题与国家节点布局`, '长节点、浏览器名称、状态与操作按钮完整显示', '概览真实计数、名称与节点搜索、清空筛选及固定底部导航']
}
