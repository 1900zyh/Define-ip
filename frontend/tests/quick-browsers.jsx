import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { QuickBrowsersPage } from '../src/pages/QuickBrowsersPage'
import { NoticeContext } from '../src/components/Toast'
import '../src/crystal.css'

export async function run() {
  const root = createRoot(document.getElementById('root'))
  const starts = [], checks = [], policies = [], managed = [], errors = []
  const assert = (value, message) => { if (!value) throw new Error(message) }
  const tick = () => new Promise(resolve => setTimeout(resolve, 30))
  const input = name => document.querySelector('input[aria-label="' + name + '"]')
  const port = () => input('本机 SOCKS5 端口')
  const name = () => input('浏览器名称')
  const fill = (field, value) => flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const start = () => document.querySelector('.qb-form .btn-primary')
  const action = label => document.querySelector('[aria-label="' + label + '"]')
  const click = async el => {
    assert(el && !el.disabled, 'missing or disabled button')
    flushSync(() => el.click())
    await tick()
  }
  const openMenu = async name => {
    const trigger = action('更多操作 · ' + name)
    assert(trigger, 'missing row menu trigger')
    trigger.focus()
    flushSync(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    await tick()
    assert(document.querySelector('[role="menu"]'), 'row menu did not open from the keyboard')
  }
  const local = { id: '__local__', name: '本地浏览器', localOnly: true, fixedLocal: true }
  const solo = { id: 'solo', name: '旧浏览器', localOnly: true }
  const linked = { id: 'a', name: '办公', routeId: 'r', status: 'connected' }
  const other = { id: 'b', name: '其他', routeId: 'complex' }
  const proxy = { id: 'p', name: 'FlClash', type: 'socks5', host: '127.0.0.1', port: 7890 }
  const routes = [{ id: 'r', name: '默认', hops: [{ kind: 'proxy', id: 'p' }] },
    { id: 'complex', name: '复杂链路', hops: [{ kind: 'server', id: 's' }, { kind: 'proxy', id: 'p' }] }]
  const nodes = [
    { id: 'us1', country: 'US', name: '西雅图', source: 'first', current: true },
    { id: 'jp1', country: 'JP', name: '东京', source: 'second' },
    { id: 'jp2', country: 'JP', name: '大阪', source: 'second' },
    { id: 'us2', country: 'US', name: '纽约', source: 'second' },
  ]
  const choose = (label, value) => flushSync(() => {
    const field = document.querySelector('select[aria-label="' + label + '"]')
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const defaults = {
    discoverNodes: async () => nodes,
    browsers: [local, solo, linked, other], routes, proxies: [proxy], windows: {}, pending: new Set(), loading: false,
    discoverPorts: async () => [7891, 7890, 7890, 0, 65536],
    onStart: async (...args) => { starts.push(args); return args[2] || 'new' },
    onWhitelist: async (binding, enabled) => { policies.push({ ...binding, enabled }) }, onManage: id => managed.push(id),
    onExit: async binding => { checks.push(binding); return { ip: '203.0.113.45', country: 'JP' } },
  }
  const draw = options => flushSync(() => root.render(
    <NoticeContext.Provider value={message => errors.push(message)}>
      <QuickBrowsersPage {...defaults} {...options} />
    </NoticeContext.Provider>))
  const create = () => click(document.querySelector('.qb-create'))
  const cancel = () => click(action('关闭面板'))
  const usePort = () => click(document.querySelector('.qb-modes button:nth-child(2)'))
  draw({ browsers: [local] })
  await tick()
  assert(!start() && !starts.length, 'Unexpected launch or open panel')
  await click(document.querySelector('.desktop-empty .btn-primary'))
  assert(name().value === '美国-浏览器-1', 'did not default to the current profile')
  await click(document.querySelector('.qb-modes button:nth-child(2)'))
  assert(port().value === '7890' && name().value === '浏览器-7890', 'wrong initial selection')
  assert(!document.querySelector('tbody tr') && document.querySelectorAll('.qb-ports button').length === 2, 'reserved browser or invalid port')
  await click(start())
  assert(starts[0].join('|') === '7890|浏览器-7890|', 'wrong create request')
  assert(!start(), 'Successful creation did not close the panel')
  await create()
  await usePort()
  await click([...document.querySelectorAll('.qb-ports button')].find(b => b.textContent.trim() === '7891'))
  assert(port().value === '7891' && name().value === '浏览器-7891', 'port choice did not update name')
  await cancel()
  draw({})
  const states = () => [...document.querySelectorAll('tbody .qb-state')].map(el => el.textContent.trim())
  assert(states()[0] === '未绑定' && states()[1] === '未启动', 'closed or unbound window mislabelled')
  draw({ browsers: [{ ...linked, status: 'failed' }] })
  assert(states()[0] === '连接失败', 'failed connection was hidden')
  draw({ windows: { solo: 'open', a: 'open' } })
  assert(states()[0] === '仅本机' && states()[1] === '已连接', 'open state was confused with route state')
  draw({ windows: { a: 'open' }, browsers: [{ ...linked, status: 'retrying' }] })
  assert(states()[0] === '重连中', 'retrying route reported a connection')
  draw({})
  await click(action('绑定 · 旧浏览器'))
  assert(starts.length === 1 && !name() && document.querySelector('.qb-form-heading p').textContent === '旧浏览器', 'Binding should require explicit confirmation')
  await usePort()
  fill(port(), '7891')
  await click(start())
  await click(action('启动 · 办公'))
  assert(starts[1].join('|') === '7891|旧浏览器|solo' && starts[2].join('|') === '7890|办公|a', 'row lost selected endpoint or identity')
  assert(!action('启动 · 其他') && !action('检测出口 · 其他'), 'rewrote complex route')
  await openMenu('其他')
  await click(action('管理 · 其他'))
  assert(managed[0] === 'b', 'wrong manager selection')
  await create()
  await usePort()
  fill(port(), '7891')
  fill(name(), '办公')
  assert(start().disabled, 'allowed an implicit route change')
  fill(name(), '新浏览器')
  for (const bad of ['0', '65536', '1.5', '7890,7891', '1e3']) {
    fill(port(), bad)
    assert(start().disabled, 'accepted invalid port ' + bad)
  }
  fill(port(), '1080')
  await click([...document.querySelectorAll('button')].find(b => b.textContent.trim() === '刷新端口'))
  assert(port().value === '1080' && name().value === '新浏览器', 'refresh overwrote manual input')
  assert(document.querySelector('.qb-discovery').textContent === '端口待验证', 'manual port inherited successful FlClash status')
  draw({ windows: { solo: 'open', a: 'open' } })
  assert(action('绑定 · 旧浏览器').disabled && action('切换 · 办公'), 'unsafe live rebind or missing switch')
  await cancel()
  const policy = action('域名白名单 · 办公')
  const matchesRow = (binding, expectedPort) => binding?.browserId === 'a' && binding.routeId === 'r' && binding.port === expectedPort
  assert(policy.getAttribute('aria-checked') === 'true', 'whitelist should default on')
  await click(policy)
  assert(matchesRow(policies[0], 7890) && policies[0].enabled === false && !checks.length, 'wrong whitelist binding or automatic exit request')
  await click(action('检测出口 · 办公'))
  const snapshot = () => document.querySelector('.qb-exit')?.textContent ?? ''
  assert(matchesRow(checks[0], 7890) && snapshot().includes('203.0.113.45') && snapshot().includes('日本'), 'wrong exit binding or details')
  draw({ browsers: [{ ...linked, disableDomainWhitelist: true }], proxies: [{ ...proxy, port: 7891 }] })
  assert(!snapshot().includes('203.0.113.45'), 'stale result after port change')
  await click(action('域名白名单 · 办公'))
  await click(action('检测出口 · 办公'))
  assert(matchesRow(policies[1], 7891) && policies[1].enabled === true && matchesRow(checks[1], 7891), 'stale binding after port change')
  draw({ proxies: [{ ...proxy, hasPassword: true }] })
  assert(!action('检测出口 · 办公') && !action('启动 · 办公'), 'ignored authentication')
  await create()
  await usePort()
  fill(port(), '1080')
  draw({ onStart: async () => { throw new Error('端口不可用') } })
  await click(start())
  assert(document.querySelector('.qb-submit [role=alert]').textContent === '端口不可用' && !start().disabled && port().value === '1080', 'failure prevented retry')
  draw({})
  await click(document.querySelector('.qb-modes button'))
  choose('节点来源', 'second')
  choose('国家或地区', 'US')
  assert(name().value === '美国-浏览器-1', 'wrong region')
  choose('国家或地区', 'JP')
  choose('FlClash 节点', 'jp2')
  await click(start())
  assert(starts.at(-1)[0].nodeId === 'jp2' && starts.at(-1)[1] === '日本-浏览器-2', 'wrong node selection')
  await create()
  fill(name(), '办公')
  assert(start().disabled, 'implicit change to existing browser')
  await cancel()
  await openMenu('办公')
  await click(action('换节点 · 办公'))
  assert(document.activeElement?.getAttribute('aria-label') === '国家或地区', 'Changing node did not move keyboard focus to the form')
  assert(!name() && !document.querySelector('.qb-modes'), 'Changing modes could lose the rebind target')
  choose('节点来源', 'second')
  choose('FlClash 节点', 'jp2')
  await click(start())
  const [choice, ,id] = starts.at(-1)
  assert(id === 'a' && choice.previousPort === 7890 && choice.routeId === 'r' && choice.nodeId === 'jp2', 'wrong explicit rebind')
  const bound = { ...linked, nodeId: 'jp2', routeId: 'flnode:jp2', nodePort: 23456 }
  draw({ browsers: [bound], windows: { a: 'open' } })
  await openMenu('办公')
  assert(!action('换节点 · 办公') && document.querySelector('.qb-endpoint').textContent.includes('23456'), 'unsafe rebind or no port')
  flushSync(() => document.querySelector('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await tick()
  assert(!document.querySelector('[role="menu"]') && document.activeElement === action('更多操作 · 办公'), 'menu Escape did not restore trigger focus')
  await click(action('检测出口 · 办公'))
  assert(checks.at(-1).nodeId === 'jp2' && !checks.at(-1).port && snapshot().includes('日本'), 'incorrect active node check')
  draw({ browsers: [bound] })
  assert(!action('检测出口 · 办公') && !snapshot().includes('203.0.113.45'), 'stale exit after close')
  draw({ browsers: [bound], discoverNodes: async () => nodes.slice(0, 1) })
  await openMenu('办公')
  await click(action('换节点 · 办公'))
  await click(document.querySelector('.qb-refresh'))
  assert(start().disabled && action('启动 · 办公').disabled, 'fell back after stale selection')
  await cancel()
  assert(document.activeElement === action('更多操作 · 办公'), 'Rebind cancellation lost the menu trigger')
  await click(document.querySelector('.qb-reload'))
  draw({})
  await click(action('绑定 · 旧浏览器'))
  draw({ browsers: [{ ...solo, id: 'different' }] })
  assert(start().disabled, 'A stale binding could target a different browser of the same name')
  await cancel()
  let settle, submits = 0
  draw({ onStart: () => { submits++; return new Promise(resolve => { settle = resolve }) } })
  await create()
  await usePort()
  const sheet = document.querySelector('.qb-form')
  await click(start())
  flushSync(() => {
    sheet.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert(submits === 1 && sheet.isConnected && name().disabled && port().disabled && start().disabled, 'Pending launch modified or sent twice')
  settle('')
  await tick()
  assert(!start().disabled && port().value === '7890', 'Interrupted launch lost its draft')
  await cancel()
  root.unmount()
  return ['右侧面板确认绑定、失败保留输入、取消还原焦点', '配置与国家节点选择', '自动端口、换绑与失效保护', '端口发现与手动输入', '窗口与连接状态区分', '复用与修复绑定', '保护内置及运行中的浏览器', '白名单与出口检测', '失败后可重试']
}
