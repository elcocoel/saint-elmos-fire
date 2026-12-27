// Fire host file. The rail's two cards, in the overlay
// language with our tokens: the "+" card (this machine's apps, each on its own button: found apps, a built-in one to
// connect again, a first step such as Open Code in Claude), an app's card, opened from its rail icon (what's coming
// through: where it stands, what it offers, what it doesn't and why, its bridge's last error, the agent's own chat), and
// an app's right-click menu (Disconnect). The setup message an outside agent pasted to build its own bridge is not
// offered (it mostly failed); its guide stays in packages/saint-elmo-contract/connect.
'use client';

import { watchView } from '@elmo/ui/view-changes';
import { useEffect, useRef, useState } from 'react';
import { useDismiss } from '@elmo/ui/dismiss';
import { Plugs } from '@phosphor-icons/react';
import { CornerClose, SurfaceHead } from '@elmo/ui/SurfaceHead';
import { takesLine } from '@elmo/ui/size';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { actionLabel, actOnHome, connectHome, disconnectHome, fetchSetupChat, ORCA_HOME, progressWords, type Home, type SetupChat } from '@elmo/orca-client/homes';

/** An app on this machine, offered on its own button: a built-in one the user disconnected or one found here (one click,
 *  no paste: its connection comes with Fire), or the first step one needs (Open Code in Claude). The window's empty
 *  side panel offers the same rows (OrcaPanel). */
export function BuiltInRow({ home, onDone, quiet, titled }: { home: Home; onDone: () => void; /** In the window's empty side panel: the panel's own hint type. */ quiet?: boolean;
  /** The card around it has the app's name as its title. */ titled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = async (secondary = false) => {
    setBusy(true);
    setError(null);
    try {
      const action = secondary ? home.secondaryAction : home.action;
      if (action) {
        await actOnHome(home.id, action, fetch);
        setBusy(false);
      } else {
        await connectHome(home.id);
        onDone();
      }
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
      setBusy(false);
    }
  };
  const label = home.action ? actionLabel(home.action, home.name, home.step) : busy ? 'Connecting' : `Connect ${home.name}`;
  return (
    <div className="fm-connect-builtin" data-home={home.id}>
      {/* With no button to name it, the app's name comes first: among other apps a reason alone names none. */}
      {(!label || (home.action === 'signing-in' && !titled)) && <p className={quiet ? 'fm-empty__title' : 'fm-connect-lead'}>{home.name}</p>}
      {home.action && home.reason ? <p className={quiet ? 'fm-empty__hint' : 'fm-connect-lead'}>{home.reason}</p> : null}
      {home.with && <p className={quiet ? 'fm-empty__hint' : 'fm-connect-lead'}>{takesLine(home)}</p>}
      <div className="fm-connect-actions" data-has-secondary={home.secondaryAction ? true : undefined}
        style={quiet ? { justifyContent: 'center', marginTop: 'var(--space-2)' } : undefined}>
        {label && <button type="button" className="fm-connect-copy" disabled={busy}
          onKeyDown={(event) => { if (home.action && ['Enter', ' '].includes(event.key)) event.preventDefault(); }}
          onClick={() => void connect()}>{label}</button>}
        {home.secondaryAction && actionLabel(home.secondaryAction, home.name) && <button type="button"
          className="fm-overlay-control" disabled={busy} onClick={() => void connect(true)}>
          {actionLabel(home.secondaryAction, home.name)}</button>}
      </div>
      {error && error !== home.reason && <span className="fm-connect-reason" role="alert">{error}</span>}
    </div>
  );
}

/** The "+" card: this machine's apps, each on its own button. It can be closed at any time; the progress lives on the
 * rail icon. */
export function ConnectCard({ available = [], onClose }: { available?: readonly Home[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose, [ref, '[data-connect-trigger]']);
  return (
    <div className="fm-menu fm-connect" role="dialog" aria-label="Connect an agent" ref={ref}>
      <SurfaceHead icon={<Plugs aria-hidden="true" />} title="Connect an agent" onClose={onClose} />
      {available.map((home) => <BuiltInRow key={home.id} home={home} onDone={onClose} />)}
    </div>
  );
}

/** The agent's own chat, where it connected itself, read-only and live, in Fire's transcript look. */
function SetupChatView({ id, name }: { id: string; name: string }) {
  const [chat, setChat] = useState<SetupChat | null>(null);
  useEffect(() => watchView(`setup:${id}`, () => fetchSetupChat(id), (next) => { if (next) setChat(next); }).stop, [id]);
  if (!chat) return null;
  return (
    <div className="fm-setup-chat" aria-label={`${name}'s own chat, read-only`}>
      <div className="fm-menu-head">{`${chat.title} · read-only`}</div>
      {chat.messages.map((message, index) => (
        <div key={index} className="fm-setup-msg" data-role={message.role}>
          <span className="fm-setup-who">{message.role === 'user' ? 'You' : name}</span>
          <p className="fm-setup-text">{message.text}</p>
        </div>
      ))}
    </div>
  );
}

/** What an app can offer, in a few words each (contract.json's capabilities). */
const OFFER_WORDS: Record<string, string> = {
  start: 'new chats', models: "each chat's model", continue: 'carrying on read-only chats', usage: 'how full the context is',
  accountUsage: 'the usage meter', attachments: 'attachments', attachmentUpload: 'its own attachment store',
  files: "the chats' files", search: 'search', git: 'git', closeReopen: 'close and reopen', handoff: 'hand-off',
  crew: 'the crew', outline: 'the navigator', olderHistory: 'older history', queueEdit: 'editing the queue', steer: 'steer',
  queuePause: "the queue's pause", questions: 'questions', rename: 'rename', workspaces: 'workspaces',
  statusWords: 'status words', agentRef: 'each chat once', where: 'the where line', backgroundWork: 'background work',
  reveal: 'open in the app', items: 'rows as Fire draws them', homeState: 'reachability', pace: 'a slower pace for glanced chats',
};
const CORE = new Set(['see', 'drive', 'answer', 'settings']);

/** One app's card, from its rail icon (or its right-click menu once connected): what's coming through ("I
 * just want to know what's flowing through"): where it stands, what it offers, what it doesn't and why in its bridge's
 * words, what its bridge last sent back when something didn't work, and the agent's own chat, live. */
export function HomeProgressCard({ home, onClose }: { home: Home; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose, [ref, '[data-progress-trigger]']);
  const words = progressWords(home);
  const offers = home.switchedOn ?? [];
  const extras = offers.filter((cap) => !CORE.has(cap)).map((cap) => OFFER_WORDS[cap] ?? cap);
  // one line per reason: a bridge often gives the same reason for many
  const reasons = new Map<string, string[]>();
  for (const [cap, why] of Object.entries(home.notOffered ?? {})) reasons.set(why, [...(reasons.get(why) ?? []), OFFER_WORDS[cap] ?? cap]);
  return (
    <div className="fm-menu fm-home-progress" role="dialog" aria-label={`${home.name}: what's coming through`} ref={ref}>
      <SurfaceHead icon={<AgentIcon agent={home.agent} size={14} />} title={home.name} onClose={onClose} />
      <p className="fm-connect-lead" data-state={home.state}>{words.charAt(0).toUpperCase() + words.slice(1)}</p>
      {home.action === 'start-orca' || (home.id !== ORCA_HOME && home.action && actionLabel(home.action, home.name)) ? <BuiltInRow home={home} onDone={onClose} titled />
        : home.reason ? <p className="fm-connect-lead fm-connect-reason">{home.reason}</p> : null}
      {offers.length ? (
        <p className="fm-connect-lead" data-offers="">
          {`Offers: chats, sending, queue, stop, approvals, settings${extras.length ? `, ${extras.join(', ')}` : ''}`}
        </p>
      ) : null}
      {[...reasons].map(([why, caps]) => (
        <p key={why} className="fm-connect-lead fm-connect-note" data-not-offered="" title={why}>{`Not offered: ${caps.join(', ')}`}</p>
      ))}
      {home.lastError ? (
        <p className="fm-connect-lead fm-connect-reason" data-last-error="">{`Last error: ${home.lastError.text}`}</p>
      ) : null}
      {home.setupChat ? <SetupChatView id={home.id} name={home.name} /> : null}
    </div>
  );
}

/** An app's right-click menu on the rail: its card (what's coming through), and Disconnect, with one confirm in Fire's close-confirm language (its chats leave Fire; its agent can
 * connect it again, or, for a built-in app like Orca, the "+" card). With ``onDisconnect`` the rail drops the app the
 * moment the confirm lands and, if the engine says no, opens this menu again with ``error``. */
export function HomeMenu({ home, top, onClose, onShowProgress, onDisconnect, error: failed }: {
  home: Home; top?: number; onClose: () => void; onShowProgress?: () => void; onDisconnect?: (home: Home) => void; error?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<'menu' | 'confirm' | 'busy'>(failed ? 'confirm' : 'menu');
  const [error, setError] = useState<string | null>(failed ?? null);
  useDismiss(true, onClose, [ref, '[data-menu-trigger]']);
  const disconnect = async () => {
    if (onDisconnect) {
      onDisconnect(home); // at once: the rail drops it now, and a refusal comes back here in words
      return;
    }
    setStep('busy');
    try {
      await disconnectHome(home.id);
      onClose();
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
      setStep('confirm');
    }
  };
  return (
    <div className="fm-menu fm-home-menu fm-has-corner-close" data-tone="warning" role="menu" aria-label={home.name} ref={ref}
      style={top === undefined ? undefined : { top }}>
      <CornerClose onClose={onClose} />
      {step === 'menu' ? (
        <>
          {onShowProgress && !home.builtIn ? (
            <button type="button" role="menuitem" className="fm-menu-item" onClick={onShowProgress}>Status</button>
          ) : null}
          <button type="button" role="menuitem" className="fm-menu-item" onClick={() => setStep('confirm')}>{`Disconnect ${home.name}`}</button>
        </>
      ) : (
        <>
          <p className="fm-connect-lead">{`Disconnect ${home.name}?`}</p>
          {error ? <p className="fm-connect-lead fm-connect-reason">{error}</p> : null}
          <div className="fm-connect-actions">
            <button type="button" className="fm-overlay-control fm-overlay-control--row fm-overlay-control--danger fm-home-menu-go" disabled={step === 'busy'} onClick={disconnect}>Disconnect</button>
          </div>
        </>
      )}
    </div>
  );
}
