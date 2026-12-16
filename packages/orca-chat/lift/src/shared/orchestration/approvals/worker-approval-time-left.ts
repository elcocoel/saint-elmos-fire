// Lifted from: orca src/shared/orchestration/approvals/worker-approval-time-left.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** Seconds left before the agent decides on its own, as m:ss; null once past or unknown. */
export function workerApprovalTimeLeft(expiresAt: string | undefined, now: number): string | null {
  const left = expiresAt ? Math.ceil((Date.parse(expiresAt) - now) / 1_000) : Number.NaN
  if (!Number.isFinite(left) || left <= 0) {
    return null
  }
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
}
