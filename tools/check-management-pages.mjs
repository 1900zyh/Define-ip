import { checkEdgeFixture } from './edge-fixture.mjs'
import './check-branding.mjs'

for (const size of [{ width: 1280, height: 820 }, { width: 1080, height: 720 }]) {
  await checkEdgeFixture('settings-page', size)
  await checkEdgeFixture('quick-layout', size)
}

for (const name of ['quick-browsers', 'quick-exit-batch', 'browser-sites', 'routes-page', 'route-editor', 'resource-lists']) {
  await checkEdgeFixture(name)
}
