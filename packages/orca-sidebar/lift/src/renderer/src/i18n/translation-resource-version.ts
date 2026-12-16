// Lifted from: orca src/renderer/src/i18n/translation-resource-version.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
let version = 0
const listeners = new Set<() => void>()

export function getTranslationResourceVersion(): number {
  return version
}

export function advanceTranslationResourceVersion(): void {
  version += 1
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeTranslationResourceVersion(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
