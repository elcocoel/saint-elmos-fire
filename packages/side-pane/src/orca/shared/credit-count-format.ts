// Ported from stablyai/orca @ ccd4592: src/shared/credit-count-format.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: none
const CREDIT_COUNT_FORMATTER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })

export function formatCreditCount(count: number): string {
  const safeCount = Number.isFinite(count) ? Math.max(0, count) : 0
  return CREDIT_COUNT_FORMATTER.format(safeCount)
}
