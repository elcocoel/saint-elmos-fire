// Orca 1.4.309's large chat history notice and its Free up space confirm, in Fire's notice line. Orca's own:
// perf-notice-toast.tsx (showPerfNotice, the orca-chat-history copy), DeleteOldOrcaChatsDialog.tsx (the confirm, the
// "Deleting old chats…" line and each answer's line). The loop is chat-history-notice.ts; the words and rules are the
// carried code (@elmo/orca-chat, src/chat-history.ts). The look is Fire's: a line with its action and its ×, and the
// anchored confirm, where Orca has a sonner toast and a modal dialog.
//
// Like Orca's toast the notice stays until the user closes it (duration Infinity), and its × is "not now": the notice
// stays quiet for its snooze window. Free up space is the user's own: it goes through a window command an agent is
// refused at (@elmo/orca-client/chat-history).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Clock, Lightbulb } from '@phosphor-icons/react';
import {
  CHAT_HISTORY_COPY,
  chatHistoryNoticeWords,
  deleteOldChatsWords,
  deletionOutcome,
  recordPerfNoticeShown,
  snoozePerfNotice,
  type ChatHistoryNotice,
  type DeletionOutcome,
} from '@elmo/orca-chat/generated/chat.js';
import { deleteOldChats, readChatHistory, readOldChats } from '@elmo/orca-client/chat-history';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { CloseButton } from '@elmo/ui/CloseButton';
import { startChatHistoryNoticeLoop } from './chat-history-notice';
import { CHAT_HISTORY_CHANGED } from '../appearance/OrcaChatHistorySetting';
import './chat-history-notice.css';

/** Settings at Orca's Agents page, where the row is (Orca's openCleanupSetting). */
export function openChatHistorySetting() {
  window.dispatchEvent(new CustomEvent('fire:settings.open', { detail: { section: 'Orca Agents' } }));
}

type Line =
  | { kind: 'notice'; notice: ChatHistoryNotice }
  | { kind: 'deleting' }
  | { kind: 'outcome'; outcome: DeletionOutcome };

/** Orca's quiet time besides typing: a modal or a confirm open, or Settings (a dialog in Fire's window). */
function busy(settingsOpen: () => boolean): boolean {
  return settingsOpen() || !!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"]');
}

export function OrcaChatHistoryNotice({ settingsOpen }: { settingsOpen: boolean }) {
  const [line, setLine] = useState<Line | null>(null);
  const [confirm, setConfirm] = useState<{ trigger: HTMLElement; notice: ChatHistoryNotice } | null>(null);
  const settings = useRef(settingsOpen);
  settings.current = settingsOpen;

  useEffect(() => startChatHistoryNoticeLoop({
    readSettings: async () => (await readChatHistory({ size: false })).settings,
    readUsage: async () => (await readChatHistory()).usage,
    readPreview: readOldChats,
    show: (notice, at) => {
      recordPerfNoticeShown(notice.id, at);
      setLine({ kind: 'notice', notice });
    },
    busy: () => busy(() => settings.current),
    focused: () => document.hasFocus(),
    now: () => Date.now(),
  }), []);

  // The × is "not now" on every line the notice became (Orca's toasts share one id, so its onDismiss stays).
  const close = () => {
    snoozePerfNotice('orca-chat-history', Date.now());
    setConfirm(null);
    setLine(null);
  };
  const open = () => {
    setLine(null);
    openChatHistorySetting();
  };
  async function free(notice: ChatHistoryNotice) {
    setConfirm(null);
    setLine({ kind: 'deleting' });
    // Nothing was sent when the window refuses the press (an agent's); say so as Orca's failure says it.
    const result = await deleteOldChats(notice.previewId).catch(() => ({ status: 'failed' as const }));
    window.dispatchEvent(new Event(CHAT_HISTORY_CHANGED));
    setLine({ kind: 'outcome', outcome: deletionOutcome(result) });
  }

  if (!line) return null;
  if (line.kind === 'deleting') return <NoticeShape title={CHAT_HISTORY_COPY.deleting} />;
  if (line.kind === 'outcome') {
    const { outcome } = line;
    return <NoticeShape title={outcome.title} description={outcome.description} tone={outcome.tone === 'error' ? 'error' : undefined}
      icon={outcome.waiting ? <Clock aria-hidden /> : undefined} onClose={close}
      action={<button type="button" className="fm-overlay-control" onClick={open}>
        {outcome.action.label}{outcome.action.kind === 'review' && <ArrowRight aria-hidden />}</button>} />;
  }
  const { notice } = line;
  const words = chatHistoryNoticeWords(notice);
  const confirmWords = deleteOldChatsWords(notice);
  return <>
    <NoticeShape title={words.title} description={words.description} icon={<Lightbulb aria-hidden />} onClose={close}
      action={<button type="button" className="fm-overlay-control" data-surface-human-only=""
        onClick={event => setConfirm({ trigger: event.currentTarget, notice })}>{words.action}</button>} />
    {confirm && <ActionConfirm pending={{ action: { label: confirmWords.confirm }, trigger: confirm.trigger,
      question: confirmWords.title, preview: confirmWords.description, cancelLabel: confirmWords.cancel }}
      onClose={() => setConfirm(null)} onConfirm={() => void free(confirm.notice)} />}
  </>;
}

/** Orca's toast in Fire's line: an icon, the title over its description, the action, and the × (none while deleting:
 *  Orca's loading toast can't be dismissed). */
function NoticeShape({ title, description, icon, action, tone, onClose }: {
  title: string; description?: string | null; icon?: ReactNode; action?: ReactNode; tone?: 'error'; onClose?: () => void;
}) {
  return createPortal(
    <div className="fm-line fm-line--floating fm-chat-history-notice" role={tone === 'error' ? 'alert' : 'status'} data-tone={tone}
      aria-busy={onClose ? undefined : true}>
      {icon && <span className="fm-chat-history-notice-icon">{icon}</span>}
      <p className="fm-line-text"><span className="fm-chat-history-notice-title">{title}</span>
        {description && <span className="fm-chat-history-notice-detail">{description}</span>}</p>
      {action}
      {onClose && <CloseButton onClose={onClose} small />}
    </div>,
    document.body,
  );
}
