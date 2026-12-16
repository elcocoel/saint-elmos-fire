// fire host file (B): the frame Fire draws one chat in, as setup's chat does:
// FloorConversation's wrappers and one focused TabGroupPanel (root and body), no tab strip. Fire's setup chat and
// another app's single chats draw through it.
import type { ReactNode } from 'react';

export function SingleChatFrame({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div className={'compact-viewport flex h-full min-h-0 min-w-0 w-full flex-1 flex-col bg-[var(--background)]' /* token-exempt -- structural full-width flex containment */}>
      <div className="floor-workspace-body flex flex-1 overflow-hidden">
        <div className="floor-conversation flex flex-1 flex-col overflow-hidden">
          <div className="fm-panes flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <div className="group/tab-group relative flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden" data-tab-group-id={id} data-focused="">
              <div data-tab-group-body-id={id} className="relative flex-1 min-h-0 overflow-hidden">
                <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col">{children}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
