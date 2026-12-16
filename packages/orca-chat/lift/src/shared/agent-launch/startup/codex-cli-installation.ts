// Lifted from: orca src/shared/agent-launch/startup/codex-cli-installation.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { isValidAppVersion, parseCliVersion } from '../../app-lifecycle/identity/app-version'

export const CODEX_MINIMUM_SUPPORTED_VERSION = '0.136.0'

/** Codex's binary problem in the shape builds before `agentInstallation` send and save. */
export type CodexInstallationProblem = {
  installedVersion: string | null
  minimumVersion: string
}

export function parseCodexCliVersion(output: string | null | undefined): string | null {
  const lines = output?.split(/\r?\n/).map((line) => line.trim()) ?? []
  const identified = lines.filter((line) => /^codex(?:-cli)?\s/i.test(line))
  const candidates = identified.length ? identified : lines.filter(Boolean)
  const versions = candidates.map((line) => {
    const value = line.replace(/^codex(?:-cli)?\s+/i, '').replace(/^v/i, '')
    return isValidAppVersion(value) ? parseCliVersion(value) : null
  })
  return versions.length && versions.every((version) => version !== null && version === versions[0])
    ? versions[0]
    : null
}

export function readCodexInstallationProblem(value: unknown): CodexInstallationProblem | undefined {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('installedVersion' in value) ||
    !('minimumVersion' in value) ||
    (value.installedVersion !== null &&
      (typeof value.installedVersion !== 'string' || !isValidAppVersion(value.installedVersion))) ||
    typeof value.minimumVersion !== 'string' ||
    !isValidAppVersion(value.minimumVersion)
  ) {
    return undefined
  }
  return { installedVersion: value.installedVersion, minimumVersion: value.minimumVersion }
}
