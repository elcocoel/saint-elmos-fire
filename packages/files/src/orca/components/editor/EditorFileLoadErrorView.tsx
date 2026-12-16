// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/EditorFileLoadErrorView.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's view and words ("Unable to load file", the reason, "Retry"; "Binary file —
// cannot display"; "File too large to open") in our tokens (fm-file-empty in ../../../files.css), Phosphor for lucide,
// English; the engine's own words are the reason (Orca: its IPC error, translated). Orca's WSL notice has no place on a
// Mac. New: an action beside Retry (the host's: "Open with default app", since a click opens files that way).
import type { JSX, ReactNode } from 'react'
import { WarningCircle, ArrowClockwise } from '@phosphor-icons/react'

export default function EditorFileLoadErrorView({
  title = 'Unable to load file',
  reason,
  onRetry,
  action,
}: {
  title?: string
  reason?: string | null
  onRetry?: () => void
  action?: ReactNode
}): JSX.Element {
  return (
    <div className="fm-file-empty" role="alert" data-file-error="">
      <WarningCircle aria-hidden className="fm-file-empty-icon" />
      <div className="fm-file-empty-title">{title}</div>
      {reason ? <div className="fm-file-empty-detail">{reason}</div> : null}
      {onRetry || action ? (
        <div className="fm-file-empty-actions">
          {onRetry ? (
            <button type="button" className="fm-file-button" onClick={onRetry}>
              <ArrowClockwise aria-hidden />
              Retry
            </button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  )
}
