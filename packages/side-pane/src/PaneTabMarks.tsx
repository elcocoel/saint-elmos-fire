// The same activity mark as the side panel, with Fire's audio queue beside it.
import type { TreeChat } from '@elmo/orca-client/orca-tree';
import { AudioQueuedDot, ChatActivityMark } from './ChatRowContent';

export function PaneTabMarks({ chat, voiceOn }: { chat: TreeChat; voiceOn: boolean }) {
  const activity = <ChatActivityMark chat={chat} />;
  if (!chat.unheard || voiceOn) return activity;
  return (
    <span className="inline-flex items-center" style={{ gap: 'var(--space-1)' }}>
      {activity}
      <AudioQueuedDot />
    </span>
  );
}
