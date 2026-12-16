// Fire shim at the boundary of: orca src/main/agent-hooks/installation/locking/managed-hook-install-lock.ts
// Mode: shim
// Modifications: withManagedHookInstallLock runs its work in turn inside this process; Orca's cross-process lock files are not carried.
let tail: Promise<unknown> = Promise.resolve()

export async function withManagedHookInstallLock<T>(
  _home: string,
  _signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  const next = tail.then(run, run)
  tail = next.catch(() => undefined)
  return await next
}
