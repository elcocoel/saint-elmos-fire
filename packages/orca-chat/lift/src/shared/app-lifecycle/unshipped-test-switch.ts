// Lifted from: orca src/shared/app-lifecycle/unshipped-test-switch.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { getAppEnvironment, hasAppEnvironment } from './app-environment'

/** A test-only env switch: honored in tests and unpackaged dev builds, never in a shipped build. */
export function unshippedTestSwitchOn(name: string): boolean {
  if (hasAppEnvironment() && getAppEnvironment().isPackaged()) {
    return false
  }
  return typeof process !== 'undefined' && process.env?.[name] === '1'
}
