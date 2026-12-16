'use client';

import { ArrowClockwise, CaretDown, SlidersHorizontal, Sparkle, SpinnerGap, Wrench } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { boundStatusActions, statusText, type StatusAction, type StatusDescription, type StatusEntity, type StatusRow } from './checks-and-status';
import { ListCommandForm } from './ListCommandForm';
import type { FormOption, ListCommand } from './list-with-details';
import { WorldCommandConfirm } from './WorldCommandConfirm';

type Choice = ReturnType<typeof boundStatusActions>[number];
const actionIcons = { repair: Wrench, refresh: ArrowClockwise, sparkle: Sparkle };

type Override = { agent: string; commandInput: string };
type Draft = Override & { agents: FormOption[] };

function CustomizeAction({ choice, home, disabled, onPick }: {
  choice: Choice; home: string; disabled: boolean;
  onPick: (trigger: HTMLButtonElement, input: Override, label: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const spec = choice.spec.customize!;
  const anchor = trigger.current;

  async function prepare() {
    const reader = new AbortController();
    request.current = reader;
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch('/api/commands', { method: 'POST', signal: reader.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(choice.prepare) });
      const answer = await response.json();
      const view = answer.result?.view as Draft | undefined;
      if (!response.ok || !answer.ok || !view?.agents?.some(option => option.value === view.agent)
        || typeof view.commandInput !== 'string') throw new Error();
      setDraft(view);
    } catch {
      if (!reader.signal.aborted) setFailed(true);
    } finally {
      if (!reader.signal.aborted) setLoading(false);
    }
  }

  return <>
    <button type="button" ref={trigger} className="fm-status-action fm-status-chevron" data-appearance={choice.spec.appearance}
      aria-label={spec.label} title={spec.label} aria-haspopup="menu" aria-expanded={menu} aria-busy={loading}
      disabled={disabled || loading} onClick={() => setMenu(open => !open)}>
      {loading ? <SpinnerGap className="fm-status-spin" aria-hidden /> : <CaretDown aria-hidden />}
    </button>
    {menu && anchor && <PopupMenu anchor={anchor} point="bottom-end"
      label={spec.label} close={() => setMenu(false)} items={[{ label: spec.menuItem, icon: <SlidersHorizontal aria-hidden />, action: () => void prepare() }]} />}
    {failed && <span role="alert" className="fm-status-action-notice" data-failed>{spec.failed}</span>}
    {draft && <ListCommandForm home={home} label={choice.spec.label} caption={spec.caption} form={{
      submitLabel: spec.submit, fields: [
        { id: 'agent', label: spec.agentLabel, kind: 'select', menu: true, options: draft.agents, default: draft.agent, required: true },
        { id: 'commandInput', label: spec.inputLabel, kind: 'textarea', default: draft.commandInput, required: true },
      ],
    }} unavailable={spec.failed} failure={choice.spec.failed} onClose={() => { setDraft(undefined); anchor?.focus(); }}
      onSubmit={async ({ agent, commandInput }) => {
        const option = draft.agents.find(option => option.value === agent);
        if (!anchor || !option || typeof commandInput !== 'string' || !commandInput) throw new Error();
        setDraft(undefined);
        onPick(anchor, { agent: option.value, commandInput }, option.label);
      }} />}
  </>;
}

export function StatusCheckActions({ description, catalogue, home, entity, rows, placement, subject, refresh, onOpenChat }: {
  description: StatusDescription; catalogue: ListCommand[]; home: string; entity: StatusEntity;
  rows: StatusRow[]; placement: StatusAction['placement']; subject: string;
  refresh: () => void; onOpenChat: (chat: string) => void;
}) {
  const choices = boundStatusActions(description, catalogue, home, entity, rows, placement);
  const [menu, setMenu] = useState<{ trigger: HTMLButtonElement; point: { x: number; y: number } }>();
  const [pending, setPending] = useState<{ choice: Choice; trigger: HTMLButtonElement; input?: Override; agentLabel?: string }>();
  const [running, setRunning] = useState<StatusAction>();
  const busy = useRef(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>();
  const menuLabel = choices.find(({ spec }) => spec.menu)?.spec.menu;
  const menuRunning = running?.menu === menuLabel ? running : undefined;
  const direct = choices.filter(({ spec }) => !spec.menu);

  async function confirm() {
    if (!pending || busy.current) return;
    const { choice, trigger, input } = pending;
    const { spec } = choice;
    // A poll may have removed or replaced an item while its confirmation was open.
    const current = choices.find(item => item.spec === spec)?.call;
    setPending(undefined);
    trigger.focus({ preventScroll: true });
    if (!current || JSON.stringify(current) !== JSON.stringify(choice.call)) return;
    busy.current = true;
    setRunning(spec);
    setNotice(undefined);
    try {
      const response = await fetch('/api/commands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...current, arguments: { ...current.arguments, ...input } }),
      });
      const answer: { ok: boolean; code?: string; result?: { view?: unknown } } = await response.json();
      if (!response.ok || !answer.ok) {
        setNotice({ failed: true, text: answer.code === 'outcome_unknown'
          ? description.states.commandUncertain?.title ?? spec.failed : spec.failed });
      } else {
        setNotice({ text: spec.done });
        const chat = statusText(answer.result?.view, spec.openChat);
        if (chat) onOpenChat(chat);
      }
    } catch {
      setNotice({ text: description.states.commandUncertain?.title ?? spec.failed, failed: true });
    } finally {
      if (spec.refresh) refresh();
      busy.current = false;
      setRunning(undefined);
    }
  }

  if (!choices.length && !notice && !running) return null;
  return <div className="fm-status-actions">
    {direct.map(choice => {
      const { spec, call } = choice;
      const Icon = running === spec ? SpinnerGap : actionIcons[spec.icon];
      const button = <button key={spec.label} type="button" className="fm-status-action" data-appearance={spec.appearance} disabled={!call || !!running}
        title={spec.hint} aria-busy={running === spec} onClick={event => setPending({ choice, trigger: event.currentTarget })}>
        <Icon aria-hidden className={running === spec ? 'fm-status-spin' : undefined} />
        {running === spec ? spec.busy : spec.label}
      </button>;
      return choice.prepare ? <span className="fm-status-split" key={spec.label}>{button}
        <CustomizeAction key={JSON.stringify(choice.prepare)} choice={choice} home={home} disabled={!!running}
          onPick={(trigger, input, agentLabel) => setPending({ choice, trigger, input, agentLabel })} />
      </span> : button;
    })}
    {menuLabel && <button type="button" className="fm-status-action" aria-haspopup="menu" aria-expanded={!!menu}
      aria-busy={!!menuRunning} disabled={!!running || !choices.some(({ spec, call }) => spec.menu && call)}
      onClick={event => {
        const trigger = event.currentTarget, rect = trigger.getBoundingClientRect();
        setMenu(open => open ? undefined : { trigger, point: { x: rect.left, y: rect.bottom } });
      }}>
      {menuRunning ? <SpinnerGap className="fm-status-spin" aria-hidden /> : <ArrowClockwise aria-hidden />}
      {menuRunning?.busy ?? menuLabel}<CaretDown aria-hidden />
    </button>}
    {menu && menuLabel && <PopupMenu label={menuLabel} anchor={menu.trigger} point={menu.point} close={() => setMenu(undefined)}
      items={choices.filter(({ spec }) => spec.menu === menuLabel).map(choice => ({
        label: choice.spec.label, disabled: !choice.call,
        action: () => setPending({ choice, trigger: menu.trigger }),
      }))} />}
    {pending && <WorldCommandConfirm
      pending={{ action: { label: pending.choice.spec.label }, title: subject, trigger: pending.trigger, preview: pending.agentLabel ?? pending.choice.spec.hint }}
      onClose={() => setPending(undefined)} onConfirm={() => void confirm()} />}
    {notice && <span role={notice.failed ? 'alert' : 'status'} className="fm-status-action-notice" data-failed={notice.failed}>{notice.text}</span>}
  </div>;
}
