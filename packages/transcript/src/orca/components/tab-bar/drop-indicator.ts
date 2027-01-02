// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/drop-indicator.ts and tab-width-rules.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Only the tab state, border and width class helpers are taken (no drop-indicator insertion marks yet).
//   2. A tab's minimum is Orca's 144px (--size-tab-min), or the row's room when that is less (orca-theme.css, "a tab's
//      minimum"): with room every tab shows whole; when the row runs out the tabs shrink together down to it, their names
//      still legible, and then the strip scrolls. Never a percentage of the strip: the strip is sized from its tabs, so
//      a browser reads that percentage as 0 while sizing it and as 144px after, and the last tab was cut (v0.2.83).
//   3. The open tab's line is one stroke (--stroke), as thin as the line beside an agent's reply (SpeakerTurn's
//      border-l); Orca's is 2px.
//   4. The open tab always has its line, also when it is the pane's only tab; Orca hides it then.
export const ACTIVE_TAB_INDICATOR_CLASSES =
  'pointer-events-none absolute inset-x-0 bottom-0 h-[var(--stroke)] bg-tab-active-indicator z-20'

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
  'w-max max-w-[300px] flex-initial [&>*]:max-w-[300px]'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
