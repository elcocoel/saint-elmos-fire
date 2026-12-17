// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/drop-indicator.ts and tab-width-rules.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Only the tab state, border and width class helpers are taken (no drop-indicator insertion marks yet).
//   2. In a strip narrower than one tab (a bot's chat among three bots) the tab takes the strip and its name gives way,
//      so its × stays in view: Orca's 144px minimum, never more than the strip.
export const ACTIVE_TAB_INDICATOR_CLASSES =
  'pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-tab-active-indicator z-20 group-data-[single-tab]/tab-strip:hidden'

export function getTabRootStateClasses(isActive: boolean): string {
  return isActive
    ? 'bg-tab-active text-tab-active-foreground'
    : 'bg-tab-inactive text-tab-inactive-foreground hover:text-tab-active-foreground'
}

export function getTabStripBorderClasses(
  hasTabsToRight: boolean,
  options?: { includeTopBorder?: boolean }
): string {
  const includeTopBorder = options?.includeTopBorder ?? true
  return [
    includeTopBorder ? 'border-t' : '',
    'border-r border-border',
    hasTabsToRight ? '' : 'border-r-transparent'
  ]
    .filter(Boolean)
    .join(' ')
}

// Cap intrinsic child widths too, so flex shrink starts from 300px even for very long labels.
export const CONTENT_TAB_CONTAINER_WIDTH_CLASSES =
  'w-max max-w-[300px] min-w-[min(144px,100%)] flex-initial [&>*]:max-w-[300px]'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
