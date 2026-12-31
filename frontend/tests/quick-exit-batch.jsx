import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { QuickBrowsersPage } from '../src/pages/QuickBrowsersPage'
import '../src/crystal.css'

export async function run() {
  const root = createRoot(document.getElementById('root'))
  const ids = ['jp', 'us', 'hk', 'tw', 'closed', 'other', 'unchecked']
  const nodes = ids.map((id, i) => ({ id, name: '节点 ' + id, country: ['JP', 'US', 'HK', 'TW', 'JP', 'US', 'JP'][i], source: 'fixture' }))
  const browsers = nodes.map(({ id }) => ({ id, name: '实例 ' + id, nodeId: id, routeId: 'flnode:' + id, status: 'connected', nodePort: 23001 }))
  const windows = Object.fromEntries(ids.filter(id => id !== 'closed').map(id => [id, 'open']))
  const calls = [], deferred = new Map()
  let inFlight = 0, peak = 0
  const unexpected = () => { throw Error('Batch triggered a modification') }
  const onExit = binding => {
    const { browserId, nodeId, routeId } = binding
    assert(browserId === nodeId && routeId === 'flnode:' + nodeId && !('port' in binding), 'Wrong binding for ' + browserId)
    calls.push(browserId)
    peak = Math.max(peak, ++inFlight)
    return new Promise((resolve, reject) => deferred.set(browserId, result => {
      inFlight--
      deferred.delete(browserId)
      if (result instanceof Error) reject(result)
      else resolve({ country: result, ip: '2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff' })
    }))
  }
  const draw = overrides => flushSync(() => root.render(<QuickBrowsersPage browsers={browsers} windows={windows}
    proxies={[]} routes={[]} pending={new Set()} loading={false} discoverPorts={async () => []} discoverNodes={async () => nodes}
    onStart={unexpected} onWhitelist={unexpected} onManage={unexpected} onExit={onExit} {...overrides} />))
  function assert(ok, message) { if (!ok) throw Error(message) }
  const tick = () => new Promise(resolve => setTimeout(resolve, 35))
  const label = value => document.querySelector('[aria-label="' + value + '"]')
  const select = id => label('选择 · 实例 ' + id)
  const row = id => select(id)?.closest('tr')
  const batch = () => document.querySelector('.qb-batch')
  const summary = () => document.querySelector('.qb-progress')?.textContent || ''
  const click = element => flushSync(() => element.click())
  const settle = async (id, value) => { assert(deferred.has(id), 'Missing check for ' + id); deferred.get(id)(value); await tick() }
  const field = () => label('搜索浏览器')
  const search = text => flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })

  draw({})
  await tick()
  const all = label('选择当前列表中的实例')
  assert(batch().disabled && !calls.length, 'No explicit selection or check should occur')
  click(select('jp'))
  assert(all.indeterminate && !calls.length, 'Mixed selection flag or passive network activity')
  search('实例 us')
  assert(batch().disabled && !select('us').checked, 'Search carried a hidden selection')
  click(label('选择当前列表中的实例'))
  assert(select('us').checked && !calls.length, 'Select all should only select visible rows')
  search('')
  for (const id of ids.slice(0, 6)) click(select(id))
  assert(batch().textContent.includes('6') && !calls.length, 'Selection scope wrong')
  click(batch())
  assert(calls.join() === 'jp,us,hk' && batch().disabled && peak === 3, 'Initial checks should be bounded')
  assert(row('tw').textContent.includes('等待检测'), 'Queued item missing')
  assert(label('检测出口 · 实例 unchecked').disabled, 'Single check enabled during batch')
  await settle('us', 'JP')
  assert(row('us').textContent.includes('标注 美国') && row('us').textContent.includes('日本 · Cloudflare') &&
    row('us').textContent.includes('与节点标注不符') && row('us').querySelector('time')?.dateTime, 'Measured and expected regions are not separate')
  draw({ windows: { ...windows, tw: undefined, other: undefined } })
  await settle('jp', 'JP')
  assert(summary().includes('1 项检测成功') && summary().includes('1 项地区不符'), 'Partial progress missing')
  await settle('hk', new Error('出口检测超时，请检查代理连接后重试'))
  assert(calls.join() === 'jp,us,hk,tw' && peak === 3, 'Stale or unready route was probed')
  await settle('tw', 'TW')
  assert(summary().includes('6/6') && summary().includes('3 项未检测') && summary().includes('1 项失败'), 'Wrong batch summary')
  assert(row('hk').textContent.includes('检测超时') && row('closed').textContent.includes('启动浏览器后可检测'), 'Missing distinct reasons')
  assert(!row('tw').querySelector('time') && !row('unchecked').querySelector('time'), 'Stale or unselected result displayed')
  search('实例 us')
  await tick()
  assert(row('us').querySelector('time') && batch().disabled && calls.length === 4, 'Filtering lost a saved result or launched another probe')
  search('')
  click(label('重新检测出口 · 实例 hk'))
  assert(calls.at(-1) === 'hk', 'Row retry did not reuse the selected binding')
  await settle('hk', new Error('无法检测出口 IP 和国家或地区'))
  assert(row('hk').textContent.includes('检测失败') && !row('hk').textContent.includes('检测超时'), 'Non-timeout failure mislabeled')
  draw({ browsers: browsers.map(browser => browser.id === 'us' ? { ...browser, nodePort: 24567 } : browser) })
  assert(!row('us').querySelector('time'), 'Changed runtime port kept its old result')
  root.unmount()
  return ['选择范围、无后台探测、最多三个并发', '逐项结果、地区不符、检测时间与来源、超时及未就绪提示', '筛选保留有效结果、单行重试、链路变化忽略旧结果']
}
