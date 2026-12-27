// The one way to choose a model with its effort (tools/check-one-choice.mjs): the message box's picker, whole. The
// message box draws these parts itself (ChatSettingsPicker.tsx), and every other place that lets the user choose a model
// draws the same ones with its own contents. Ported from Orca with that file; its header names the sources.
//
//   ModelPicker    the trigger and the popover, for a place with a model of its own
//   ModelBody      what the popover holds: search, the models, the chosen one's effort and speed on its row
//   AgentRail      the agents beside the models; AgentModels puts the two together
'use client';

import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Brain } from '@phosphor-icons/react';

import { SemanticIcon } from '@/shared/control-dock-widgets';
import { NATIVE_CHAT_SESSION_OPTION_COPY as COPY, nativeChatLevelLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels';
import { DefaultPin, ModelChoiceList, OptionSelect, type ModelChoice } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { Popover, usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { Tooltip } from '@elmo/ui/Tooltip';
import { structuredAgentLabel } from '@elmo/orca-chat/generated/chat.js';

type Level = Readonly<{ value: string; label: string }>;

export type ModelEffort = Readonly<{
  levels: readonly Level[];
  value: string | null | undefined;
  onChoose: (value: string) => void;
  busy?: boolean;
  disabled?: boolean;
  /** Making the level that is on the default: kept by the chosen model's own pin, and a pin of its own only where that
   * model isn't in the list. */
  pin?: Readonly<{ pinned: boolean; what: string; disabled?: boolean; onPin: () => unknown }> | null;
}>;
export type ModelSpeed = Readonly<{ fast: boolean; onChoose: (fast: boolean) => void; busy?: boolean; disabled?: boolean }>;

export type ModelBodyProps = Readonly<{
  models: readonly ModelChoice[];
  current: string | null | undefined;
  onChoose?: (id: string) => void;
  disabled?: boolean;
  busy?: boolean;
  /** The app also takes a model it doesn't list: its name is typed in the search. */
  typed?: boolean;
  effort?: ModelEffort | null;
  speed?: ModelSpeed | null;
  /** The app's own settings of the chosen model, after its effort and speed. */
  more?: ReactNode;
  defaultId?: string | null;
  onPin?: (id: string) => unknown;
  /** Rows above the models for the same search (Orca's CLI update section). */
  top?: (query: string) => ReactNode;
  /** Rows under the list. */
  children?: ReactNode;
}>;

/** Search, then the models; the chosen one carries its own settings on its row, each a compact select. */
export function ModelBody({ models, current, onChoose, disabled, busy, typed, effort, speed, more, defaultId, onPin, top, children }: ModelBodyProps) {
  const levels = effort?.levels.length ? effort : null;
  // The chosen model's row carries its settings; where it isn't in the list, a row under the list does.
  const onRow = models.some((model) => model.id === current) || !!(typed && current);
  // One pin in a row: the chosen model's keeps its effort too, and is on only when both are the default.
  const effortPin = levels?.pin ?? null;
  const chosen = models.find((model) => model.id === current);
  const pins = onPin ? {
    defaultId: defaultId === current && effortPin && !effortPin.pinned ? null : defaultId,
    currentPinned: effortPin ? `${chosen?.label || current}, ${effortPin.what}` : undefined,
    onPin: (id: string) => void (async () => {
      if (id !== defaultId) await onPin(id);
      if (id === current && effortPin && !effortPin.pinned) await effortPin.onPin();
    })(),
  } : {};
  const settings = levels || speed || more ? (
    <>
      {levels ? (
        <OptionSelect
          title={COPY.effort}
          choices={levels.levels.map((level) => ({ value: level.value, label: nativeChatLevelLabel(level.value, level.label) }))}
          value={levels.value}
          disabled={levels.disabled}
          busy={levels.busy}
          onChoose={levels.onChoose}
        />
      ) : null}
      {effortPin && !onRow ? <DefaultPin {...effortPin} /> : null}
      {speed ? (
        <OptionSelect
          title={COPY.speed}
          choices={[{ value: 'false', label: COPY.standard }, { value: 'true', label: COPY.fast }]}
          value={String(speed.fast)}
          disabled={speed.disabled}
          busy={speed.busy}
          onChoose={(value) => { if (value !== String(speed.fast)) speed.onChoose(value === 'true'); }}
        />
      ) : null}
      {more}
    </>
  ) : null;
  return (
    <>
      <ModelChoiceList models={models} current={current} top={top} disabled={disabled} busy={busy} typed={typed}
        currentControls={onRow ? settings : null} onChoose={onChoose} {...pins} />
      {children}
      {!onRow && settings ? (
        <div className="fm-option-rows">
          <div className="fm-option-row fm-model-controls">{settings}</div>
        </div>
      ) : null}
    </>
  );
}

/** The rail's tabs: Orca's vertical tablist, arrows and Home/End moving between them. */
export function AgentRail({ agents, browsed, running, picked, disabled, onBrowse }: {
  agents: readonly string[]; browsed: string; running: string; picked: string | null; disabled: boolean;
  onBrowse: (agent: string) => void;
}) {
  return (
    <div className="fm-agent-rail" role="tablist" aria-orientation="vertical" aria-label="Agents"
      onKeyDown={(event) => {
        const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
        const index = tabs.indexOf(event.target as HTMLElement);
        const to = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
          : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
        if (to === null || index < 0) return;
        event.preventDefault();
        event.stopPropagation();
        tabs[(to + tabs.length) % tabs.length]?.focus();
      }}>
      {agents.map((agent) => {
        const label = structuredAgentLabel(agent);
        return (
          <Tooltip key={agent} label={label} side="left">
            <button type="button" role="tab" className="fm-agent-rail-tab" aria-label={label}
              aria-selected={agent === browsed} tabIndex={agent === browsed ? 0 : -1} disabled={disabled}
              data-running={agent === running || undefined} data-picked={agent === picked || undefined}
              onClick={() => onBrowse(agent)}>
              <AgentIcon agent={agent} size={16} />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** The rail beside the browsed agent's models; `children` is that agent's ModelBody, `notice` the lines under both. */
export function AgentModels({ notice, children, ...rail }: Parameters<typeof AgentRail>[0] & { notice?: ReactNode; children: ReactNode }) {
  return (
    <div className="fm-agent-switcher">
      <div className="fm-agent-switcher-body">
        <AgentRail {...rail} />
        <div className="fm-agent-pane" role="tabpanel" aria-label={structuredAgentLabel(rail.browsed)}>{children}</div>
      </div>
      {notice}
    </div>
  );
}

export const LOADING_MODELS = <div className="fm-model-empty">Loading models</div>;

/** The effort beside the model's name; not when the name already says it ("Default (recommended)", "default"). */
export function effortFact(effort: string | null | undefined, name: string | null | undefined): string | null {
  return !effort || (effort === 'default' && /\bdefault\b/i.test(name ?? '')) ? null : effort;
}

/** The model's name, then the facts chosen with it, and the disclosure. */
export function ModelTrigger({ innerRef, id, label, short, facts, title, called, description, describedBy, open, disabled, onPress }: {
  innerRef: Ref<HTMLButtonElement>; id?: string; label?: string | null;
  /** The name where the row is tight (the message box). */
  short?: string | null; facts: readonly string[]; title?: string;
  /** What a screen reader calls it. */
  called: string; description?: string; describedBy?: string; open: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <button ref={innerRef} id={id} type="button" className="sovereign-model-selector-trigger fm-model-trigger" aria-label={called}
      aria-haspopup="dialog" aria-expanded={open} {...(description ? { 'aria-description': description } : {})}
      aria-describedby={describedBy} title={title} disabled={disabled} onClick={onPress}>
      {label ? <span className="fm-model-label-full">{label}</span> : null}
      {label && short ? <span className="fm-model-label-short" aria-hidden="true">{short}</span> : null}
      {facts.map((fact) => <small key={fact}>{fact}</small>)}
      <SemanticIcon name="disclosure" className="sovereign-model-selector-chevron" />
    </button>
  );
}

/** The width the popover opens at; it grows to what its list needs, and scrolls inside itself after that. */
const WIDTH = 396;

/** The popover's place and focus for a trigger: above it, or under it where that side has more room. */
export function useModelPopover(trigger: React.RefObject<HTMLButtonElement | null>, roomiest = false) {
  const [side, setSide] = useState<'top' | 'bottom'>('top');
  const popover = usePopover(trigger, 'center', WIDTH, { side });
  useEffect(() => {
    if (popover.open) popover.panel.current?.querySelector<HTMLElement>('input')?.focus();
  }, [popover.open, popover.panel]);
  const toggle = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (roomiest && rect && !popover.open) setSide(window.innerHeight - rect.bottom > rect.top ? 'bottom' : 'top');
    popover.setOpen((was) => !was);
  };
  return { ...popover, toggle };
}

export function ModelPopover({ popover, host, children }: {
  popover: ReturnType<typeof usePopover>; host?: Element | null; children: ReactNode;
}) {
  if (!popover.open) return null;
  return (
    <Popover fixedSize onClose={() => popover.close()} title={COPY.model} icon={<Brain aria-hidden="true" />} place={popover.place}
      panel={popover.panel} label={COPY.model} className="fm-popover--model fm-model-picker" host={host}>
      {children}
    </Popover>
  );
}

/** A model of a place's own: the message box's trigger and popover, with that place's models and what it does with a pick. */
export function ModelPicker({ id, called = COPY.model, describedBy, shown, editable = true, ...body }: ModelBodyProps & {
  id?: string; called?: string; describedBy?: string;
  /** What it says when the value is none of the models. */
  shown?: string;
  /** Off: the trigger shows the choice and opens nothing. */
  editable?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useModelPopover(trigger, true);
  const model = body.models.find((entry) => entry.id === body.current);
  const label = model ? model.label || model.id : shown || body.current || COPY.model;
  const facts = [body.effort?.levels.length ? effortFact(body.effort.value, label) : null, body.speed?.fast ? COPY.fast.toLowerCase() : null]
    .filter((fact): fact is string => Boolean(fact));
  return (
    <>
      <ModelTrigger innerRef={trigger} id={id} label={label} facts={facts} called={[called, label, ...facts].join(' ')} describedBy={describedBy}
        title={[body.current || label, ...facts].join(' · ')} open={popover.open} disabled={!editable} onPress={popover.toggle} />
      {/* A dialog the browser holds above the page takes its popover with it. */}
      <ModelPopover popover={popover} host={popover.open ? trigger.current?.closest('dialog') : null}>
        <ModelBody {...body} />
      </ModelPopover>
    </>
  );
}
