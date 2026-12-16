// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/TabDragPreview.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The leading icon is the chat's agent glyph (Cl / Cx / Oc) instead of Orca's terminal, browser,
//      file-type or agent icons; the ghost's markup is Orca's.
//   2. The ghost's look is Orca 1.4.301's (rounded-md, the floating border, the popover fill, text-xs, shadow-floating,
//      data-testid tab-drag-preview), drawn by `.fm-tab-drag-preview` (orca-theme.css) in Fire's tokens: dnd-kit draws
//      the ghost outside `.fm-shell`, where the shell's Tailwind colour bindings don't reach (it was see-through, with
//      a grey 2px-round border and no shadow).
import type * as React from 'react'
import type { TabDragItemData } from '../tab-group/tab-drag-data'
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon'

// Fill DragOverlay’s source-sized wrapper so the portal ghost stays aligned with the cursor outside its strip.
export default function TabDragPreview({ drag }: { drag: TabDragItemData }): React.JSX.Element {
  return (
    <div data-testid="tab-drag-preview" className="fm-tab-drag-preview pointer-events-none flex h-full w-full items-center gap-1.5 px-2">
      <span className="inline-flex shrink-0">
        <span className="fm-glyph"><AgentIcon agent={drag.agent ?? null} /></span>
      </span>
      <span className="truncate">{drag.label}</span>
      {drag.color ? (
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: drag.color }} />
      ) : null}
    </div>
  )
}
