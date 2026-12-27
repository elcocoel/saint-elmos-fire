// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/native-chat/tools/lines/NativeChatToolFileTarget.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: a tool run's file (Read, Edit, Write…) is a link with the same ways as a file link
// in the words (./NativeChatMarkdownLink.tsx's useNativeChatFileLink: a plain click the Mac's default app;
// ⌘-click Fire's viewer beside the chat; the right-click Orca's menu), in place of Orca's link-click context. Orca's
// markup otherwise: a span with the link role inside the row's button, its whole path for assistive tech, Enter and
// Space open it, and opening never toggles the row. A deleted file (`openable` false) stays plain text, as in Orca.
'use client';

import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import type { MouseEvent } from 'react';
import { useNativeChatFileLink } from './NativeChatMarkdownLink';
import { NativeChatScopeContext } from '../media/text/NativeChatTextAttachments';
import { useContext } from 'react';

export function NativeChatToolFileTarget({
  path,
  label,
  className,
  openable = true,
}: {
  path: string;
  label: string;
  className: string;
  /** False when there is nothing left to open, such as a deleted file. */
  openable?: boolean;
}): React.JSX.Element {
  const scope = useContext(NativeChatScopeContext);
  const link = useNativeChatFileLink(openable ? { pathText: path, line: null, column: null } : null);
  if (!openable || !scope?.sessionId) {
    return (
      <>
        <span className={className} title={path} aria-hidden="true">
          {label}
        </span>
        <span className="fm-tool-sr-only">{path}</span>
      </>
    );
  }
  return (
    <>
      <span
        role="link"
        tabIndex={0}
        className={`${className} fm-tool-line-link`}
        title={path}
        aria-label={path}
        data-native-chat-file-link={path}
        onClick={(event) => link.onClick(event)}
        {...FINGER_HOLD}
        onContextMenu={(event) => link.onContextMenu(event)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            link.onClick({
              preventDefault() {},
              stopPropagation() {},
              metaKey: event.metaKey,
              ctrlKey: event.ctrlKey,
              shiftKey: event.shiftKey,
              currentTarget: event.currentTarget,
            } as unknown as MouseEvent<HTMLElement>);
          }
        }}
      >
        {label}
      </span>
      {link.menu}
    </>
  );
}
