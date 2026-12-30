// Source-only product-name checks. No application build or user data is needed.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = name => readFileSync(path.join(root, name), 'utf8')
const name = 'Defend IP'
const metadata = JSON.parse(read('build/windows/info.json')).info['0409']
assert.equal(metadata.ProductName, name)
assert.equal(metadata.FileDescription, name)
assert.equal(metadata.CompanyName, '山水', 'Keep the original publisher attribution')
assert.match(metadata.LegalCopyright, /山水/)
assert.match(read('frontend/index.html'), /<title>Defend IP<\/title>/)
assert.match(read('frontend/src/components/TitleBar.tsx'), /titlebar-name">Defend IP</)
assert.match(read('frontend/src/components/Sidebar.tsx'), /aria-label="主导航"/)
assert.ok(!read('frontend/src/components/Sidebar.tsx').includes('sidebar-brand'), 'Use the title bar as the single brand')
assert.match(read('internal/desktop/app.go'), /Name:\s+"Defend IP"/)
assert.match(read('internal/desktop/app.go'), /Title:\s+"Defend IP"/)
assert.match(read('build/config.yml'), /productName: "Defend IP"/)
assert.match(read('tools/build-release.ps1'), /name = 'Defend IP'/)
console.log('PASS Defend IP HTML, navigation, window, Windows metadata and future package display name')

function checkDisplayStrings(directory) {
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const file = path.posix.join(directory, entry.name)
    if (entry.isDirectory()) checkDisplayStrings(file)
    else if (/\.(tsx?|m?js|go)$/.test(entry.name) && !entry.name.endsWith('_test.go')) {
      assert.doesNotMatch(read(file), /山水·子房/, 'Old product display name remains in ' + file)
    }
  }
}
for (const directory of ['frontend/src', 'internal/desktop', 'internal/browserhost', 'internal/platform', 'internal/mullvad']) checkDisplayStrings(directory)
console.log('PASS runtime display strings consistently use the new product name')

assert.match(read('frontend/src/lib/theme.ts'), /shanshui.theme/)
assert.match(read('internal/platform/autostart_windows.go'), /autoStartValueName = "ShanShui"/)
assert.match(read('build/config.yml'), /productIdentifier: "com.shanshui.app"/)
assert.match(read('internal/desktop/app.go'), /WebviewUserDataPath:\s+paths\.WebView2Path\(webviewDir\)/)
assert.match(read('tools/build-release.ps1'), /executable = ['"]shanshui[.]exe['"]/)
assert.ok(read('LICENSE').includes('https://github.com/shanshuiapi/shanshui-zifang'))
console.log('PASS existing theme, startup registration, product identifier, data paths, executable name and original license are preserved')
