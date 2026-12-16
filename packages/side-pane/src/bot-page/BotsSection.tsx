// The Bots section's own controls, as Orca 1.4.309's sidebar has them (components/bots/SidebarBotsSection.tsx,
// BotCreateButton.tsx, BotGroupMembersDialog.tsx; packages/orca-bots/lift/ref):
//   row 32: the section's "+" makes a bot (bots.create) or a group room (row 47: bots.groups.create);
//   row 43: a bot row dragged to a new place saves every row's order, as Orca's drop does (bots.update {sidebarOrder},
//           bots.groups.reorder for a room);
//   row 46: Hand to bot… in a workspace's menu (HandToBotFlow): pick a bot, say what it should do; the workspace moves
//           under the bot and its agents keep running (bots.takeOver, in a new chat);
//   row 47: the owner's group rooms under the bots, each with Rename and Delete group. A room's chat (send, threads,
//           turn rows) is Orca's: pressing a room opens Orca on it (a later brief).
// Every write goes through the engine to Orca as the person (orca_bot_settings.py); the section re-reads on Orca's
// botsChanged. Fire keeps nothing of a bot or a room.
'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { DotsThree, Plus, UsersThree } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { useBotsChanged } from '@elmo/orca-client/orca-live';
import { readBotsGlobal, writeBot, type BotsGlobal } from '@elmo/orca-client/bot-settings';
import { groupWrites, label, takeOverWrite, update, type BotRecord } from '@elmo/orca-bots/generated/bot-settings';
import { Tooltip } from '@elmo/ui/Tooltip';
import { NewBotDialog, type CreatedBot } from './NewBotDialog';
import { useDismiss } from '@elmo/ui/dismiss';

/** Settings › Bots and the group rooms as Orca has them, read again on each botsChanged. */
export function useBotsGlobal(enabled = true): BotsGlobal | null {
  const changes = useBotsChanged();
  const [read, setRead] = useState<BotsGlobal | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    // Orca not reached yet (Fire opened first, or Orca restarting): read again shortly, since with no bot nothing
    // else would ask, and the Bots section's + waits on Enable bots.
    readBotsGlobal().then((next) => { if (live) setRead(next); },
      () => { if (live) again = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS); });
    return () => { live = false; clearTimeout(again); };
  }, [changes, enabled, attempt]);
  return enabled ? read : null;
}

const RETRY_MS = 3000;

/** The bots Hand to bot… offers (the Bots section's own list), for the workspace menus under it. */
export const HandToBotChoices = createContext<readonly { id: string; name: string }[]>([]);

type Form = { kind: 'group'; picked: string[] } | null;

/** The Bots section's "+": New bot (a name, then bots.create) or New group (a name and its bots). */
/** The section's + (Orca's BotSidebarNewMenu): New bot opens Orca's New bot dialog (NewBotDialog.tsx); New group…
 *  makes a group room of two bots or more. `onCreated` gets the bot just made, to open its Home chat. */
export function BotsAddButton({ bots, onCreated }: { bots: readonly TreeBot[]; onCreated?: (bot: CreatedBot) => void }) {
  const [newBot, setNewBot] = useState(false);
  const [menu, setMenu] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [name, setName] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(menu || !!form, () => { setMenu(false); setForm(null); }, [root]);
  const start = (next: Form) => { setMenu(false); setName(''); setSaid(null); setForm(next); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form || busy || !name.trim()) return;
    let write;
    try {
      write = groupWrites.create(name, form.picked);
    } catch (error) { setSaid((error as Error).message); return; }
    setBusy(true);
    writeBot(null, write).then(() => setForm(null), (error: Error) => setSaid(error.message)).finally(() => setBusy(false));
  };
  const pick = (id: string) => {
    if (form?.kind !== 'group') return;
    setForm({ kind: 'group', picked: form.picked.includes(id) ? form.picked.filter((p) => p !== id) : [...form.picked, id] });
  };
  return (
    <span className="fm-ws-actions fm-bots-add" ref={root} data-open={menu || form ? '' : undefined}>
      <Tooltip label="New bot or group" side="top">
        <button type="button" className="fm-ws-action" aria-label="New bot or group" aria-haspopup="menu" aria-expanded={menu}
          data-bots-add="" onClick={() => { setForm(null); setMenu(!menu); }}><Plus aria-hidden="true" /></button>
      </Tooltip>
      {menu ? (
        <span className="fm-ws-menu" role="menu">
          <button type="button" role="menuitem" className="fm-ws-menu-item" data-bots-add-item="bot"
            onClick={() => { setMenu(false); setNewBot(true); }}>{label('bots.section.newBot')}</button>
          {/* A group needs two bots to talk to each other (SidebarBotsSection: canCreateGroup). */}
          <button type="button" role="menuitem" className="fm-ws-menu-item" data-bots-add-item="group" disabled={bots.length < 2}
            onClick={() => start({ kind: 'group', picked: [] })}>{label('bots.groups.newGroup')}…</button>
        </span>
      ) : null}
      {form ? (
        <form className="fm-ws-menu fm-bots-form" onSubmit={submit} data-bots-form={form.kind}
          aria-label={label('bots.groups.newGroup')}>
          <input className="fm-bots-form-name" autoFocus value={name} maxLength={64} data-bots-form-name=""
            placeholder={label('bots.groups.namePlaceholder')}
            aria-label={label('bots.groups.nameIt')} onChange={(event) => setName(event.target.value)} />
          {form ? (
            <span className="fm-bots-form-pick" role="group" aria-label={label('bots.groups.members')}>
              {bots.map((bot) => (
                <label key={bot.id} className="fm-ws-menu-item">
                  <input type="checkbox" checked={form.picked.includes(bot.id)} data-bots-form-bot={bot.id}
                    onChange={() => pick(bot.id)} />{bot.name}
                </label>
              ))}
            </span>
          ) : null}
          {said ? <span className="fm-bot-note" role="alert">{said}</span> : null}
          <button type="submit" className="fm-bot-button" data-bots-form-save="" disabled={busy || !name.trim()
            || !form.picked.length}>{label('bots.groups.create')}</button>
        </form>
      ) : null}
      {newBot ? <NewBotDialog onClose={() => setNewBot(false)} onCreated={(bot) => onCreated?.(bot)} /> : null}
    </span>
  );
}

export type BotsGroupRoom = BotsGlobal['groups'][number];

/** A group room's row: its name and how many bots; Rename and Delete group in its menu; a press opens Orca on it. */
export function GroupRoomRow({ group, onOpen, entryKey }: {
  group: BotsGroupRoom; onOpen: () => void;
  /** Orca's key for the room's entry in the Bots section (bot-sidebar-entry-keys.ts), in Orca's organization. */
  entryKey?: string;
}) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name ?? '');
  const [said, setSaid] = useState<string | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(menu, () => setMenu(false), [root]);
  const send = (write: ReturnType<typeof groupWrites.delete>) => void writeBot(null, write).catch((error: Error) => setSaid(error.message));
  const rename = () => {
    setRenaming(false);
    if (name.trim() && name.trim() !== group.name && typeof group.revision === 'number') send(groupWrites.rename(group.id, group.revision, name));
    else setName(group.name ?? '');
  };
  return (
    <div className="fm-row-wrap" data-group-room={group.id} data-orca-bot-entry={entryKey} data-orca-bot-kind={entryKey ? 'group' : undefined}>
      {renaming ? (
        <input className="fm-row fm-bots-form-name" autoFocus value={name} aria-label="Rename" data-group-rename-name=""
          onChange={(event) => setName(event.target.value)} onBlur={rename}
          onKeyDown={(event) => { if (event.key === 'Enter') rename(); if (event.key === 'Escape') { setName(group.name ?? ''); setRenaming(false); } }} />
      ) : (
        <button type="button" className="fm-row fm-row--workspace" data-depth={0} onClick={onOpen}
          aria-label={`${group.name} · ${group.botIds.length} bots · opens in Orca`}>
          <span className="fm-bot-fold" aria-hidden="true" />
          <UsersThree aria-hidden="true" className="fm-bots-room-icon" />
          <span className="fm-label">{group.name}</span>
          <span className="fm-trail">{group.botIds.length}</span>
        </button>
      )}
      <span className="fm-ws-actions" ref={root} data-open={menu ? '' : undefined}>
        <button type="button" className="fm-ws-action" aria-label={`More for ${group.name}`} aria-haspopup="menu" aria-expanded={menu}
          onClick={() => { setSaid(null); setMenu(!menu); }}><DotsThree aria-hidden="true" weight="bold" /></button>
        {menu ? (
          <span className="fm-ws-menu" role="menu">
            <button type="button" role="menuitem" className="fm-ws-menu-item" data-group-menu="rename"
              onClick={() => { setMenu(false); setRenaming(true); }}>{label('bots.row.rename')}</button>
            <button type="button" role="menuitem" className="fm-ws-menu-item" data-group-menu="delete"
              onClick={() => { setMenu(false); send(groupWrites.delete(group.id)); }}>{label('bots.groups.deleteGroup')}</button>
          </span>
        ) : null}
        {said && !menu ? <span className="fm-ws-menu" role="alert" onClick={() => setSaid(null)}>{said}</span> : null}
      </span>
    </div>
  );
}

/** Row 43: drag a bot row to a new place. The drop saves an order for every row (0, 1, 2 …), as Orca's does. */
export function useBotReorder(order: readonly TreeBot[]) {
  // The rows are memoised and keep their first handlers: the dragged bot and the order are read from refs at the event.
  const dragging = useRef<string | null>(null);
  const ids = useRef<string[]>([]);
  ids.current = order.map((bot) => bot.id);
  const [over, setOver] = useState<string | null>(null);
  const drop = (target: string) => {
    const moved = dragging.current;
    dragging.current = null;
    setOver(null);
    const now = ids.current;
    if (!moved || moved === target) return;
    const next = now.filter((id) => id !== moved);
    next.splice(next.indexOf(target) + (now.indexOf(moved) < now.indexOf(target) ? 1 : 0), 0, moved);
    next.forEach((id, sidebarOrder) => void writeBot(id, update(id, { sidebarOrder })).catch(() => undefined));
  };
  return (botId: string) => ({
    draggable: true,
    'data-drop-over': over === botId ? '' : undefined,
    onDragStart: (event: DragEvent) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/x-orca-bot', botId); dragging.current = botId; },
    onDragOver: (event: DragEvent) => { if (dragging.current) { event.preventDefault(); setOver((was) => (was === botId ? was : botId)); } },
    onDragLeave: () => setOver((was) => (was === botId ? null : was)),
    onDrop: (event: DragEvent) => { event.preventDefault(); drop(botId); },
    onDragEnd: () => { dragging.current = null; setOver(null); },
  });
}

/** Hand to bot… (row 46) in a workspace's menu: the bots, What should it do with this?, then Hand over. */
export function HandToBotItem({ workspace, agents, close }: {
  workspace: { id: string; name: string }; agents: readonly string[]; close: () => void;
}) {
  const bots = useContext(HandToBotChoices);
  const [open, setOpen] = useState(false);
  const [botId, setBotId] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  if (!bots.length) return null;
  if (!open) {
    return <button type="button" role="menuitem" className="fm-ws-menu-item" data-hand-to-bot=""
      onClick={() => setOpen(true)}>Hand to bot…</button>;
  }
  const hand = () => {
    if (!botId) return;
    let write;
    try { write = takeOverWrite({ id: botId } as BotRecord, { id: workspace.id, name: workspace.name }, [...agents], goal); }
    catch (error) { setSaid((error as Error).message); return; }
    writeBot(botId, write).then(close, (error: Error) => setSaid(error.message));
  };
  return (
    <span className="fm-bots-form" role="group" aria-label={label('bots.handToBot.title', { name: workspace.name })} data-hand-to-bot-form="">
      <span className="fm-bot-section-title">{label('bots.handToBot.pick')}</span>
      {bots.map((bot) => (
        <button key={bot.id} type="button" role="menuitemradio" aria-checked={bot.id === botId} className="fm-ws-menu-item"
          data-hand-to-bot-pick={bot.id} onClick={() => setBotId(bot.id)}>{bot.name}</button>
      ))}
      <input className="fm-bots-form-name" value={goal} placeholder={label('bots.handToBot.goalPlaceholder')}
        aria-label={label('bots.handToBot.goal')} data-hand-to-bot-goal="" onChange={(event) => setGoal(event.target.value)} />
      <span className="fm-bot-note">{agents.length === 0 ? label('bots.handToBot.noAgents') : agents.length === 1
        ? label('bots.handToBot.oneAgent') : label('bots.handToBot.agents', { n: agents.length })}</span>
      {said ? <span className="fm-bot-note" role="alert">{said}</span> : null}
      <button type="button" className="fm-bot-button" disabled={!botId} data-hand-to-bot-save="" onClick={hand}>{label('bots.handToBot.handOver')}</button>
    </span>
  );
}
