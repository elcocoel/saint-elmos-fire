// Lifted from: orca src/shared/browser/client-hosting/runtime-browser-placement.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export type RuntimeBrowserServerPlacement = Readonly<{ kind: 'server' }>

export type RuntimeBrowserClientPlacement = Readonly<{
  kind: 'client'
  browserHostClientId: string
  browserHostGeneration: number
  pageHostGeneration: number
}>

export type RuntimeBrowserPlacement = RuntimeBrowserServerPlacement | RuntimeBrowserClientPlacement

export function sameRuntimeBrowserPlacement(
  left: RuntimeBrowserPlacement,
  right: RuntimeBrowserPlacement
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'server' ||
      (right.kind === 'client' &&
        left.browserHostClientId === right.browserHostClientId &&
        left.browserHostGeneration === right.browserHostGeneration &&
        left.pageHostGeneration === right.pageHostGeneration))
  )
}
