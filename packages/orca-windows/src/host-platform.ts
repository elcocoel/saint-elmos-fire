// Orca reads the browser's navigator to name the local execution host (lift/…/execution-host.ts). In Fire's page one
// file reads which system the browser runs on, the page's platform layer (packages/ui/src/client-platform.ts,
// AGENTS.md › Platforms), so the bundle (tools/bundle.mjs) points Orca's globalThis.navigator at this object, which
// asks that layer. The lift itself stays as Orca wrote it.
import { browserAgent, browserPlatform } from '@elmo/ui/client-platform'

export const fireNavigator = {
  get userAgent(): string {
    return browserAgent()
  },
  get platform(): string {
    return browserPlatform()
  }
}
