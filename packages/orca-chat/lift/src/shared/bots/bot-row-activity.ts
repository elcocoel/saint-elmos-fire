// Lifted from: orca src/shared/bots/bot-row-activity.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** The newest current/recent activity; equal clocks retain the execution host's order. */
export function newestBotActivity<T>(rows: readonly T[], updatedAt: (row: T) => number): T | null {
  return rows.reduce<T | null>(
    (best, row) => (!best || updatedAt(row) > updatedAt(best) ? row : best),
    null
  )
}
