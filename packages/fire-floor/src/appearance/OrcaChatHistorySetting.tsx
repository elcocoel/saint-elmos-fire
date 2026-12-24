// Orca 1.4.309's Settings › Agents row "Delete Orca chats when a workspace is deleted", in Fire's Orca › Agents page:
// the switch, its Recommended and Chat history badges, Orca's confirm before turning it on, and Orca's lines when the
// host is older or the write fails. Orca's own: DeleteAgentHistoryWithWorkspaceSetting.tsx (DeleteOrcaChatsSwitch,
// HistoryDeletionSwitch) and use-orca-chat-history-disk-usage.ts. Words and rules come from the carried code
// (@elmo/orca-chat, src/chat-history.ts); the look is Fire's row, switch and confirm.
//
// Turning it on or off is the user's own: the press goes through a window command an agent is refused at.
import { useEffect, useRef, useState } from 'react';
import { CHAT_HISTORY_COPY, chatHistoryBadge, chatHistoryBadgeTip, chatHistoryUpdateFailed } from '@elmo/orca-chat/generated/chat.js';
import { readChatHistory, setChatHistorySwitch, type ChatHistoryRead } from '@elmo/orca-client/chat-history';
import { SettingsBadge, SettingsPage } from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { localHostLabel } from '@elmo/ui/client-platform';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';

/** Asked by the notice's "Change setting" and after a cleanup, so an open row reads Orca again (Orca's
 *  onWorkspaceCleanupRunFinished). */
export const CHAT_HISTORY_CHANGED = 'fire:orca-chat-history.changed';

type State = { read: ChatHistoryRead | null; failed: boolean };

export function OrcaChatHistorySetting() {
  const host = localHostLabel();
  const notify = useChatLifecycle()?.notify;
  const [state, setState] = useState<State>({ read: null, failed: false });
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<HTMLElement | null>(null);
  const current = useRef(true);

  useEffect(() => {
    const changed = () => setRevision(value => value + 1);
    window.addEventListener(CHAT_HISTORY_CHANGED, changed);
    return () => window.removeEventListener(CHAT_HISTORY_CHANGED, changed);
  }, []);
  useEffect(() => {
    current.current = true;
    // An older host lacks the size; a failed read shows no badge and leaves the switch off and disabled.
    readChatHistory().then(read => { if (current.current) setState({ read, failed: false }); },
      () => { if (current.current) setState(previous => ({ read: previous.read, failed: true })); });
    return () => { current.current = false; };
  }, [revision]);

  const read = state.read;
  const supported = read?.supported ?? true;
  const enabled = read?.settings.deleteOrcaChatsWithWorkspace === true;
  const badge = supported ? chatHistoryBadge(read?.usage) : null;
  const ready = !!read && supported && !state.failed;

  async function update(on: boolean) {
    setSaving(true);
    setError(null);
    try {
      const value = await setChatHistorySwitch(on);
      setState(previous => previous.read
        ? { ...previous, read: { ...previous.read, settings: { ...previous.read.settings, deleteOrcaChatsWithWorkspace: value } } }
        : previous);
    } catch (problem) {
      // Orca's failure toast: its line, then what went wrong. Fire's notice line when the window has one.
      const line = `${chatHistoryUpdateFailed(host)} ${problem instanceof Error ? problem.message : String(problem)}`;
      if (notify) notify(line); else setError(line);
    } finally {
      setSaving(false);
    }
  }

  const description = supported ? CHAT_HISTORY_COPY.description : `Update Orca on ${host} to use this setting there.`;

  return <SettingsPage title="" card>
    <SettingsRows rows={[{ kind: 'switch', name: CHAT_HISTORY_COPY.title, userOnly: true,
      help: error ? <>{description}<span role="alert"> {error}</span></> : description,
      // Focusable so keyboard users reach the explanation too (Orca's own note).
      mark: <><SettingsBadge>{CHAT_HISTORY_COPY.recommended}</SettingsBadge>{badge && <SettingsBadge muted tip={chatHistoryBadgeTip(host)}>{badge}</SettingsBadge>}</>,
      on: enabled, off: !ready, busy: saving,
      // Turning it on deletes chats from workspaces deleted before now, so it asks first (Orca's own note).
      set: (on, event) => { if (on) setConfirming(event.currentTarget); else void update(false); } }]} />
    {confirming && <ActionConfirm pending={{ action: { label: CHAT_HISTORY_COPY.turnOn }, trigger: confirming,
      question: CHAT_HISTORY_COPY.confirmTitle, preview: CHAT_HISTORY_COPY.confirmDescription, cancelLabel: CHAT_HISTORY_COPY.cancel }}
      onClose={() => setConfirming(null)}
      onConfirm={() => { setConfirming(null); void update(true); }} />}
  </SettingsPage>;
}
