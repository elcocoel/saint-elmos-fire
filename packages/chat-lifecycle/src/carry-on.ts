// fire host file (read-only chats carry on here). When the user types or speaks
// into a read-only chat of another app that can carry it on (`continue`), the engine continues it in a live copy with
// its whole history, moves the lane (the voice and typing) to the copy, and says so in one line; the app's own chat is
// untouched. The page then opens the copy where the source was, so the pane, focus and voice are on the same chat.
// These are the floor's two decisions, kept pure (as voice-after-hide.ts is) so they are tested without a page.

import { homeOfId } from '@elmo/orca-client/offers';

/** A lane move the page didn't ask for, from the chat in view to another chat of the same app: the candidate copy.
 *  A move the page asked for (a click on another tab) has the new chat in view already, so it is never one. */
export function carriedOnTo(laneBefore: string | null, lane: string | null, connected: string | null): string | null {
  if (!lane || !laneBefore || lane === laneBefore || connected !== laneBefore) return null;
  const app = homeOfId(lane);
  return app !== null && app === homeOfId(laneBefore) ? lane : null;
}

/** What to do with a candidate copy, once the tree is read: open it (its row says it continues the chat in view),
 *  read the tree again (not listed yet), or let it go. `continues`: the row's, or undefined when it isn't listed. */
export function carryOnStep(
  pending: Readonly<{ copy: string; source: string }>,
  connected: string | null,
  continues: string | null | undefined,
): 'open' | 'read' | 'drop' {
  if (connected !== pending.source) return 'drop'; // the user moved on: leave the panes as they are
  if (continues === undefined) return 'read';
  return continues === pending.source ? 'open' : 'drop';
}
