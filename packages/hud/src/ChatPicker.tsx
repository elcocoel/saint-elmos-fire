// HUD v1: pick a chat from the HUD. The chat's name in the HUD's bar opens a small list: a search field, then
// the chats the user uses (chat-picker.ts says which and in what order), and at its end every active chat. Picking one
// switches the HUD to it; the voice goes with the selection. Fire's overlay language (@elmo/ui/overlay.css), nothing of
// its own: a cut-down sidebar, with no projects, folders, filters or settings.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useConnectedTrees } from '@elmo/orca-client/connected-trees';
import { fetchCrew, type Crew } from '@elmo/orca-client/crew';
import { fetchTree, type OrcaTree } from '@elmo/orca-client/orca-tree';
import { matchRows, pickerLists, type PickerRow } from './chat-picker';

export const USER_TURNS_URL = '/api/user-turns';
const PICKER_ID = 'hud-chat-picker';

async function fetchUserTurns(): Promise<Record<string, number>> {
  const response = await fetch(USER_TURNS_URL);
  if (!response.ok) return {};
  const body = (await response.json()) as { chats?: Record<string, number> };
  return body.chats ?? {};
}

export function ChatPicker({ current, title, onPick }: { current: string | null; title: string; onPick: (chat: string) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const list = popover.current;
    const button = trigger.current;
    if (!list || !button) return;
    button.popoverTargetElement = list;
    const toggled = (event: Event) => setOpen((event as ToggleEvent).newState === 'open');
    list.addEventListener('toggle', toggled);
    return () => list.removeEventListener('toggle', toggled);
  }, []);
  return <>
    <button ref={trigger} type="button" className="hud-chat-trigger" aria-haspopup="listbox" aria-expanded={open}
      aria-controls={PICKER_ID} title="Pick a chat">
      <span>{title}</span><CaretDown aria-hidden="true" />
    </button>
    <div ref={popover} id={PICKER_ID} {...{ popover: 'auto' }} className="fm-popover hud-chat-picker">
      {open && <PickerList current={current} onPick={chat => {
        popover.current?.hidePopover();
        onPick(chat);
      }} />}
    </div>
  </>;
}

/** Every connected app's tree; Orca's alone when the engine lists no apps (an engine without connected homes). */
function useTrees(): readonly OrcaTree[] | undefined {
  const connected = useConnectedTrees();
  const none = connected !== undefined && !Object.keys(connected).length;
  const [orca, setOrca] = useState<readonly OrcaTree[]>();
  useEffect(() => {
    if (none) fetchTree().then(tree => setOrca([tree]), () => setOrca([]));
  }, [none]);
  return none ? orca : connected && Object.values(connected);
}

function PickerList({ current, onPick }: { current: string | null; onPick: (chat: string) => void }) {
  const trees = useTrees();
  const [crew, setCrew] = useState<Crew | null>(null);
  const [turns, setTurns] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    fetchCrew().then(next => { if (live) setCrew(next); }, () => {});
    fetchUserTurns().then(next => { if (live) setTurns(next); }, () => {});
    return () => { live = false; };
  }, []);
  const lists = useMemo(() => pickerLists(trees ?? [], crew, turns), [trees, crew, turns]);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const rows = matchRows(all ? lists.active : lists.mine, query);
  const [index, setIndex] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => { setIndex(0); }, [query, all]);
  const at = Math.min(index, Math.max(rows.length - 1, 0));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length) setIndex((at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (rows[at]) onPick(rows[at].id);
    }
  };
  return <>
    <input ref={search} className="fm-popup-menu-search" type="search" placeholder="Search chats" aria-label="Search chats"
      aria-controls="hud-chat-rows" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={keys} />
    <div ref={list} id="hud-chat-rows" role="listbox" aria-label={all ? 'Active chats' : 'Your chats'} className="hud-chat-rows">
      {rows.map((row, i) => <Row key={row.id} row={row} selected={i === at} current={row.id === current} onPick={onPick} />)}
      {!rows.length && <p className="fm-overlay-label">{trees === undefined ? 'Loading' : query ? 'No match' : 'No chats'}</p>}
    </div>
    <hr className="fm-overlay-divider" />
    <button type="button" className="fm-overlay-item hud-chat-all" onClick={() => { setAll(!all); search.current?.focus(); }}>
      {all ? 'Your chats' : `All active · ${lists.active.length}`}
    </button>
  </>;
}

function Row({ row, selected, current, onPick }: { row: PickerRow; selected: boolean; current: boolean; onPick: (chat: string) => void }) {
  return <button type="button" role="option" className="fm-overlay-item" aria-selected={selected} aria-current={current || undefined}
    data-session-id={row.id} onClick={() => onPick(row.id)}>
    <span className="fm-overlay-item-body">
      <span className="fm-overlay-item-name">{row.title}</span>
      <span className="fm-overlay-item-secondary">{row.where}</span>
    </span>
    {row.stateWord && <span className="hud-chat-state" data-state={row.state}>{row.stateWord}</span>}
  </button>;
}
