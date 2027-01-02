// fire host file. Is a chat at work, for its tab (the agent mark breathes) and
// its pane (the transcript's bottom edge breathes in the accent)? Fire's black "Working" row said it for the voice's chat
// only, from the lane's own working fact; the tab and the pane say it for every chat in view, selected or not.
import { rowState, type PlacedChat } from '@elmo/orca-client/orca-tree';

/** What the lane says of itself: the facts of the view model that count. */
type Lane = { selectedView?: unknown; selectedOrcaChatId: string | null; liveState: unknown; voiceWorking: boolean };

/** The chat the lane holds is at work: its turn runs, or Fire hears the last words out. */
export const laneBusy = (lane: Pick<Lane, 'liveState' | 'voiceWorking'>): boolean => lane.liveState !== null || lane.voiceWorking;

/** The lane's own fact for this chat; null for any chat it does not hold. The same for every app: Orca's status stream
 *  knows Orca's chats only. */
export const laneWorking = (lane: Lane, id: string | null): boolean | null =>
  (id !== null && lane.selectedView && id === lane.selectedOrcaChatId ? laneBusy(lane) : null);

/** The lane's own fact for the chat it holds (`laneWorking`: true or false; null for any other chat), the listed state for
 *  the rest. A chat that needs the user (an approval, a question) says that instead, never "working". */
export function chatWorking(chat: PlacedChat | undefined, laneWorking: boolean | null): boolean {
  const listed = chat ? rowState(chat) : null;
  return listed !== 'blocked' && listed !== 'waiting' && (laneWorking ?? listed === 'working');
}

/** The chat as the tab's marks draw it: its listed state brought in line with `working` (the list lags the lane by a
 *  beat), so a turn the lane has ended shows no working light and one it has started shows it at once. A chat that needs
 *  the user keeps its own state. */
export function marksChat<T extends PlacedChat>(chat: T, working: boolean): T {
  if (chat.state === 'blocked' || chat.state === 'waiting' || working === (chat.state === 'working')) return chat;
  return { ...chat, state: working ? 'working' : 'idle' };
}
