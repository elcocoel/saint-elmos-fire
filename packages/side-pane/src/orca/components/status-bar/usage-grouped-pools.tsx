// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/status-bar/usage-grouped-pools.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: English strings in place of i18n; usage.css's classes instead of Tailwind's.
import { Fragment } from 'react'
import type { RateLimitBucket } from '../../shared/rate-limit-types'
import type { UsagePercentageDisplay } from '../../shared/usage-percentage-display'
import { formatPoolGroupLabel, formatPoolWindowLabel, type GroupedUsagePool } from './usage-pool-label'
import { formatBareUsagePercentage } from './usage-percentage-label'

// Shortest window first; an unknown window (0) sorts last. Stable, so ties keep agy's order.
function compareWindows(a: RateLimitBucket, b: RateLimitBucket): number {
  if (a.windowMinutes === b.windowMinutes) {
    return 0
  }
  if (a.windowMinutes === 0) {
    return 1
  }
  if (b.windowMinutes === 0) {
    return -1
  }
  return a.windowMinutes - b.windowMinutes
}

// Why not `name`: it repeats when agy omits bucket names, so key by length and its occurrence count.
function keyedWindows(buckets: readonly RateLimitBucket[]): { bucket: RateLimitBucket; key: string }[] {
  const seen = new Map<number, number>()
  return [...buckets].sort(compareWindows).map((bucket) => {
    const occurrence = seen.get(bucket.windowMinutes) ?? 0
    seen.set(bucket.windowMinutes, occurrence + 1)
    return { bucket, key: `${bucket.windowMinutes}:${occurrence}` }
  })
}

/** Render named model pools with their window percentages as flex children of the usage segment. */
export function GroupedPoolUsage({
  visibleBuckets,
  allBuckets,
  display,
  now
}: {
  visibleBuckets: readonly GroupedUsagePool[]
  allBuckets: readonly RateLimitBucket[]
  display: UsagePercentageDisplay
  now: number
}) {
  const groups = new Map<string, RateLimitBucket[]>()
  for (const bucket of visibleBuckets) {
    const buckets = groups.get(bucket.group) ?? []
    buckets.push(bucket)
    groups.set(bucket.group, buckets)
  }
  return (
    <>
      {[...groups].map(([group, buckets], groupIndex) => {
        const windows = keyedWindows(buckets)
        return (
          <Fragment key={group}>
            {groupIndex > 0 ? <span aria-hidden="true" className="fm-usage-pool-rule" /> : null}
            <span className="fm-usage-pool-name" title={group}>
              {formatPoolGroupLabel(group, allBuckets)}
            </span>
            {windows.map(({ bucket, key }, index) => (
              <Fragment key={key}>
                {index > 0 ? <span className="fm-usage-dot">·</span> : null}
                <span className="fm-usage-num">
                  {`${formatBareUsagePercentage(bucket.usedPercent, display)} ${formatPoolWindowLabel(bucket, now)}`.trim()}
                </span>
              </Fragment>
            ))}
          </Fragment>
        )
      })}
    </>
  )
}
