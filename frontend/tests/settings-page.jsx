import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { SettingsPage } from '../src/pages/SettingsPage'
import { Sidebar } from '../src/components/Sidebar'
import '../src/crystal.css'

export async function run() {
  const root = createRoot(document.getElementById('root'))
  const calls = []
  const initial = { closeToTray: true, autoConnectOnLaunch: false, launchAtLogin: false, defaultKeepLogin: true, keepAliveSeconds: 30 }
  const runtime = { phase: 'ready', version: '1.0', installedVersion: '1.0' }
  const backupName = 'profiles-' + 'backup'.repeat(15) + '.enc'
  const props = {
    dataDir: 'D:/portable/' + 'long-folder-name/'.repeat(18) + 'data',
    appVersion: '1.0.37', runtimeVersion: '159.0', runtimeInstalled: true,
    torRuntime: runtime, browserRuntime: runtime,
    browserSummary: { total: 3, connected: 1, failed: 0, localOnly: 1 },
    profileBackups: [{ name: backupName, size: 12345, modified: '2026-12-29 12:00', portable: true }],
    onPrepareTorRuntime: () => calls.push('tor'), onPrepareBrowserRuntime: () => calls.push('runtime'),
    onRefreshBackups: () => calls.push('backups'), onRefreshBrowserStatus: () => calls.push('browsers'),
    onOpenDataDir: () => calls.push('directory'), onRestoreBackup: async (name, password) => calls.push(['restore', name, password]),
    savingSettings: false,
  }
  function Fixture() {
    const [theme, setTheme] = useState('light')
    const [settings, setSettings] = useState(initial)
    document.documentElement.dataset.theme = theme === 'system' ? 'light' : theme
    return <div className="app">
      <div className="titlebar">界面回归测试</div>
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <Sidebar page="settings" onNavigate={page => calls.push(page)} />
        <main className="main" style={{ flex: 1, minWidth: 0 }}>
          <SettingsPage {...props} theme={theme} onThemeChange={setTheme} settings={settings}
            onSettingsChange={next => { calls.push(next); setSettings(next) }} />
        </main>
      </div>
      <div className="statusbar">本地模拟数据</div>
    </div>
  }
  const assert = (ok, message) => { if (!ok) throw Error(message) }
  const click = node => { assert(node, 'Missing button'); flushSync(() => node.click()) }
  const find = (text, scope = document) => [...scope.querySelectorAll('button')].find(b => b.textContent.trim() === text)
  const groups = { 外观: '通用', 启动与关闭: '通用', 连接: '通用', 加密与凭据: '隐私与安全', 浏览器与隐私: '隐私与安全', 数据与关于: '组件与关于', 配置备份: '配置备份' }
  const reveal = element => {
    const group = element?.closest('.settings-group')
    if (group?.hidden) click(find(groups[group.querySelector('h2').textContent], document.querySelector('.settings-categories')))
    return element
  }
  const row = name => reveal([...document.querySelectorAll('.setting-row')].find(r => r.querySelector('.setting-name')?.textContent === name))
  const group = title => reveal([...document.querySelectorAll('.settings-group')].find(g => g.querySelector('h2')?.textContent === title))
  const px = (node, prop) => parseFloat(getComputedStyle(node)[prop])
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  flushSync(() => root.render(<Fixture />))
  await document.fonts.ready
  await frame()
  for (const theme of ['light', 'dark']) {
    click(find(theme === 'light' ? '浅色' : '深色', row('主题')))
    await frame()
    assert(document.documentElement.dataset.theme === theme, 'Theme did not change')
    assert(find(theme === 'light' ? '浅色' : '深色', row('主题')).getAttribute('aria-pressed') === 'true', 'Theme selection not announced')
    assert(document.querySelectorAll('.settings-group').length === 7, 'Lost settings group')
    assert(document.querySelectorAll('.setting-row').length === 16, 'Lost settings row')
    for (const element of document.querySelectorAll('.setting-name')) assert(px(element, 'fontSize') >= 16, 'Option title is too small')
    for (const element of document.querySelectorAll('.setting-desc, .desktop-settings button, .desktop-settings .card-note')) assert(px(element, 'fontSize') >= 14, 'Description or control is too small')
    assert(px(document.querySelector('.settings-card'), 'borderTopLeftRadius') === 10, 'Settings surface lost the agreed moderate corner radius')
    for (const tab of document.querySelectorAll('.settings-categories [role="tab"]')) {
      click(tab)
      await frame()
      assert(tab.getAttribute('aria-selected') === 'true' && document.getElementById(tab.getAttribute('aria-controls')).getAttribute('aria-labelledby') === tab.id, 'Settings category semantics lost')
      for (const element of document.querySelectorAll('.settings-group:not([hidden]) .setting-row, .settings-group:not([hidden]) .settings-card, .settings-group:not([hidden]) .segmented, .settings-group:not([hidden]) .data-table, .desktop-settings-workspace')) {
        assert(element.scrollWidth <= element.clientWidth + 1, theme + ' horizontal overflow in ' + element.className)
      }
      for (const r of document.querySelectorAll('.settings-group:not([hidden]) .setting-row')) {
        const description = r.querySelector('.setting-desc').getBoundingClientRect()
        const control = r.querySelector('.segmented, .setting-actions, button')?.getBoundingClientRect()
        if (control) assert(description.right <= control.left + 1 || description.bottom <= control.top + 1, 'Control overlaps text')
      }
    }
    const scroll = document.querySelector('.desktop-settings-workspace .desktop-workspace-body')
    scroll.scrollTop = scroll.scrollHeight
    await frame()
    const bar = document.querySelector('.settings-categories').getBoundingClientRect()
    assert(bar.top >= scroll.getBoundingClientRect().top - 1, 'Settings tabs scrolled away')
    const restore = find('恢复', group('配置备份')).getBoundingClientRect()
    assert(restore.bottom <= scroll.getBoundingClientRect().bottom + 1 && restore.top >= scroll.getBoundingClientRect().top, 'Last group cannot be reached by scrolling')
    const nav = document.querySelector('.sidebar')
    const navButton = find('设置', nav)
    navButton.scrollIntoView({ block: 'nearest' })
    assert(navButton.getBoundingClientRect().bottom <= nav.getBoundingClientRect().bottom + 1, 'Settings navigation clipped')
    scroll.scrollTop = 0
  }
  const lastTab = document.querySelector('.settings-categories [role="tab"]:last-child')
  lastTab.focus()
  flushSync(() => lastTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  assert(document.activeElement === document.querySelector('.settings-categories [role="tab"]') && document.activeElement.getAttribute('aria-selected') === 'true', 'Category keyboard selection failed')
  click(find('跟随系统', row('主题')))
  assert(find('跟随系统', row('主题')).getAttribute('aria-pressed') === 'true', 'System theme state lost')
  click(find('退出应用', row('关闭主窗口时')))
  assert(calls.at(-1).closeToTray === false, 'Close preference not delivered')
  click(find('开启', row('启动后自动连接')))
  assert(calls.at(-1).autoConnectOnLaunch === true && calls.at(-1).closeToTray === false, 'Auto-connect clobbered another setting')
  click(find('开启', row('开机自启')))
  assert(calls.at(-1).launchAtLogin === true, 'Startup callback lost')
  click(find('120秒', row('SSH 连接保活')))
  assert(calls.at(-1).keepAliveSeconds === 120, 'Keepalive callback lost')
  click(find('关闭即清理', row('站点默认登录态')))
  assert(calls.at(-1).defaultKeepLogin === false, 'Login policy callback lost')
  click(find('打开', row('数据目录')))
  assert(calls.at(-1) === 'directory', 'Open data directory callback lost')
  click(find('检查更新', row('Mullvad Browser')))
  assert(calls.at(-1) === 'runtime', 'Runtime callback lost')
  click(find('刷新', row('浏览器运行时')))
  assert(calls.at(-1) === 'browsers', 'Browser refresh callback lost')
  click(find('刷新', group('配置备份')))
  assert(calls.at(-1) === 'backups', 'Backup refresh callback lost')
  click(find('恢复', group('配置备份')))
  assert(document.querySelector('[role="dialog"] input[type="password"]'), 'Portable backup password field missing')
  click(find('取消', document.querySelector('[role="dialog"]')))
  assert(!document.querySelector('[role="dialog"]'), 'Backup cancel failed')
  click(find('开启', row('可移植主密码加密')))
  const modal = document.querySelector('[role="dialog"]')
  assert(modal && px(modal.querySelector('.field > span'), 'fontSize') >= 14, 'Password dialog not readable')
  click(find('取消', modal))
  assert(!document.querySelector('[role="dialog"]'), 'Password cancel failed')
  root.unmount()
  return [`${innerWidth}×${innerHeight} 浅深主题、字号、圆角分组`, '分类切换、键盘操作、长路径与备份可达', '偏好与组件回调、密码及备份对话框']
}
