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
  const click = el => flushSync(() => el.click())
  const key = (el, key, options = {}) => flushSync(() => el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options })))
  const create = document.querySelector('.qb-create')
  const filters = [...document.querySelectorAll('.qb-filters button')]
  const count = () => document.querySelectorAll('.qb-table tbody tr').length
  assert(filters.map(button => button.querySelector('span').textContent).join(',') === '4,1,3,2', 'Window and attention counts must be independent')
  assert(!document.querySelector('.qb-form') && count() === 4, 'Homepage should start on the list')
  const navItems = [...document.querySelectorAll('.nav-item')].map(item => item.textContent.trim())
  assert(navItems.includes('快捷浏览器') && navItems.includes('浏览器') && navItems.includes('设置') && !navItems.includes('钱包'), 'Unexpected management navigation after wallet removal')
  const toggle = document.querySelector('.nav-toggle')
  click(toggle)
  assert(!document.querySelector('#network-links').offsetHeight && toggle.getAttribute('aria-expanded') === 'false', 'Network section not collapsed')
  click(toggle)
  assert(document.querySelector('#network-links').offsetHeight, 'Network section did not expand')
  function checkFocus(control) {
    const frame = control.closest('.qb-search, .qb-input') ?? control
    control.blur()
    const before = frame.getBoundingClientRect()
    const idleColor = getComputedStyle(frame).borderTopColor
    control.focus()
    const style = getComputedStyle(frame)
    assert(document.activeElement === control, 'Control did not receive focus')
    if (control !== frame) {
      const input = getComputedStyle(control)
      assert(input.outlineStyle === 'none' && input.borderLeftWidth === '0px' && input.boxShadow === 'none',
        'Double focus border on ' + control.getAttribute('aria-label'))
    }
    assert(style.borderTopWidth === '1px' && style.borderTopColor !== idleColor && style.boxShadow !== 'none' && style.outlineStyle === 'none',
      'Missing single focus border and halo on ' + control.getAttribute('aria-label'))
    assert(before.width === frame.getBoundingClientRect().width && before.height === frame.getBoundingClientRect().height, 'Focus moved field edges')
    control.blur()
    assert(style.borderTopColor === idleColor && style.boxShadow === 'none', 'Focus style remained after blur')
  }
  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme
    await frame()
    const list = document.querySelector('.quick-browsers .desktop-list-pane')
    assert(document.querySelector('.qb-table tbody tr:last-child').getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom, 'Four rows should be visible immediately')
    const searchFrame = document.querySelector('.qb-search')
    checkFocus(searchFrame.querySelector('input'))
    assert(searchFrame.getBoundingClientRect().right + 3 <= searchFrame.closest('.quick-browsers').getBoundingClientRect().right + 0.5,
      'Search focus halo clipped at right edge')
    create.focus()
    click(create)
    await frame()
    const sheet = document.querySelector('.qb-form')
    await Promise.all(sheet.getAnimations().map(animation => animation.finished))
    assert(Math.abs(sheet.getBoundingClientRect().right - innerWidth) < 1, 'Drawer must align to the right edge')
    assert(sheet.contains(document.activeElement), 'Focus lost after opening drawer')
    for (const control of sheet.querySelectorAll('select, .qb-input input')) checkFocus(control)
    click(sheet.querySelector('.qb-modes button:last-child'))
    const port = sheet.querySelector('.qb-port input')
    checkFocus(port)
    port.focus()
    const portFrame = getComputedStyle(port.closest('.qb-input'))
    const validColor = portFrame.borderTopColor
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(port, '65536')
      port.dispatchEvent(new Event('input', { bubbles: true }))
    })
    assert(portFrame.borderTopColor !== validColor && portFrame.borderTopColor === getComputedStyle(sheet.querySelector('[role=alert]')).color,
      'Port error must stay visible while typing')
    click(sheet.querySelector('.qb-modes button:first-child'))
    const first = sheet.querySelector('button')
    const lastButton = sheet.querySelector('button[type=submit]')
    assert(lastButton.getBoundingClientRect().bottom <= innerHeight, 'Submit button clipped')
    lastButton.focus()
    key(lastButton, 'Tab')
    assert(document.activeElement === first, 'Tab escaped panel')
    key(first, 'Tab', { shiftKey: true })
    key(window, 'f', { ctrlKey: true })
    assert(document.activeElement === lastButton, 'Shortcut or reverse tab escaped panel')
    assert(document.querySelector('select[aria-label="FlClash 节点"]').value === 'jp', 'Node discovery not rendered')
    for (const element of document.querySelectorAll('.qb-form, .qb-modes, .qb-library, .qb-actions, .qb-table td')) {
      assert(element.scrollWidth <= element.clientWidth + 1, `${theme} clipped content in ${element.className || element.tagName}`)
    }
    for (const element of document.querySelectorAll('.qb-table button, .qb-table .qb-state')) {
      const rect = element.getBoundingClientRect()
      const cell = element.closest('td').getBoundingClientRect()
      assert(rect.left >= cell.left && rect.right <= cell.right + 1 && rect.top >= cell.top && rect.bottom <= cell.bottom + 1, 'Action or connection state clipped by table cell')
    }
    for (const actions of document.querySelectorAll('.qb-actions')) assert(actions.offsetHeight < 44, 'Row actions wrapped')
    key(sheet, 'Escape')
    await frame()
    assert(!document.querySelector('.qb-form') && document.activeElement === create, 'Escape must restore focus')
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
  key(window, 'f', { ctrlKey: true })
  assert(document.activeElement === field, 'Ctrl+F did not focus local search')
  click(filters[1])
  assert(count() === 1 && document.querySelector('.instance-name strong').textContent === '办公浏览器', 'Incorrect open filter')
  search('23456')
  assert(count() === 1, 'Automatic port not searchable')
  search('资料')
  assert(count() === 0, 'Search bypassed active filter')
  key(field, 'Escape')
  assert(count() === 1 && !field.value, 'Search escape lost status filter')
  click(filters[2])
  assert(count() === 3, 'Incorrect closed filter')
  click(filters[3])
  assert(count() === 2, 'Failed or unbound browsers missing')
  click(create)
  await frame()
  click(document.querySelector('.qb-submit .btn-secondary'))
  await frame()
  assert(count() === 2 && filters[3].getAttribute('aria-pressed') === 'true', 'Cancel reset the filter')
  click(filters[0])
  search('资料')
  assert(document.querySelectorAll('.qb-table tbody tr').length === 1 && document.querySelector('.instance-name strong').textContent === '资料浏览器', 'Name search lost its matching instance')
  search('东京')
  assert(document.querySelectorAll('.qb-table tbody tr').length === 3, 'Node name search did not use the discovered catalog')
  search('不存在的浏览器')
  assert(!document.querySelector('.qb-table') && document.querySelector('.desktop-empty').textContent.includes('没有找到匹配'), 'Missing filtered empty state')
  flushSync(() => document.querySelector('button[aria-label="清除浏览器搜索"]').click())
  assert(document.querySelectorAll('.qb-table tbody tr').length === 4 && !calls.length, 'Search clearing changed state or initiated an external action')
  const pane = document.querySelector('.quick-browsers .desktop-list-pane')
  pane.style.maxHeight = '180px'
  pane.scrollTop = 120
  const position = pane.scrollTop
  click(create)
  await frame()
  key(document.querySelector('.qb-form'), 'Escape')
  await frame()
  assert(position > 0 && pane.scrollTop === position, 'Drawer lost scroll position')
  root.unmount()
  return [`${innerWidth}×${innerHeight} 浅深主题与国家节点布局`, '搜索、名称、端口和下拉框单层焦点及端口错误提示', '长节点、浏览器名称、状态与操作按钮完整显示', '状态计数与组合筛选、快捷搜索、侧栏折叠、面板焦点及滚动位置恢复']
}
