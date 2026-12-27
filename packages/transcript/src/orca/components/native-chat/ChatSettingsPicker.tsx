// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatPermissionModePicker.tsx
//     (the permission trigger and its small list: icon + name, one line of description, the current one marked)
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatSessionOptionPickers.tsx
//     (PickerTrigger: the model's name, the option values, a chevron; the popover above, aligned to its end)
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatModelCombobox.tsx
//     (search, then the models with the host's one-line description and a check slot; modelChoiceFilter)
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatSessionOptionRows.tsx
//     (the Effort row as a segmented group, the Speed row's Fast toggle)
//   src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx
//     (placement: the permission picker on the left of the composer's bottom row)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Fire's model slot (the bottom row's one companion-owned part) holds Orca's permission picker on its
//     left, and in Fire's own place, centred, Fire's context wheel and model trigger, which now open Orca's
//     context card (ChatContextUsage.tsx) and Orca's model popover. The model and the wheel
//     stay where Fire puts them, not on the right as in Orca; no Plan control.
//   - Orca's Radix dropdown and popover, cmdk combobox, Toggle and ToggleGroup are replaced by small
//     elements with the same structure, sizes and paddings (xs buttons 24px, menu rows 28px, items
//     4px / 8px, popovers w-72 and w-96), restyled with Fire's tokens; Phosphor icons for lucide's;
//     English strings. Reads and writes go through the companion server (GET / POST
//     /api/chats/{id}/options → agentSession.options / setOption) instead of Orca's option state machine.
//   - Kept from Orca: picking the current value writes nothing; the popover stays open on desktop; the model search matches every typed word anywhere in the id, label or description;
//     Full access reads in the warning colour; nothing locks while the agent works.
//   - Another app's chat (Codex and Claude Code chats came without it): the same chip, drawn from the
//     chat's own permission setting (the app's choices, in its words; the options' `permission`), and every other
//     setting the app reports as a row in the model popover, like Effort (`settings`); a pick goes to the app by the
//     setting's own key, and the app's answer shows. A setting the app won't change here shows, not picked.
//   - The model popover's layout (approved 20 Dec): the current model's own settings sit on its row, after its name,
//     each a compact select (its effort, its speed, the app's settings, the effort's pin), instead of the Effort and
//     Speed rows under the list; the check slot leads each row; the rail's tabs and the list keep one row height.
//     Another agent's picked model carries its efforts the same way.
'use client';

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Brain, CaretDown, Check, PencilRuler, ShieldCheck, SlidersHorizontal, X } from '@phosphor-icons/react';

import { touchLayout } from '@elmo/ui/client-platform';
import { SemanticIcon } from '@/shared/control-dock-widgets';
import {
  useChatSettings,
  type ChatModelOption,
  type ChatOptionKey,
  type ChatOwnSetting,
  type ChatSettingsOptions,
} from '@elmo/orca-client/chat-settings';
import {
  isAgentChatPermissionMode,
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  NATIVE_CHAT_PERMISSION_PICKER_TITLE,
  nativeChatPermissionCurrentLabel,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel,
  type AgentChatPermissionMode,
} from '../../shared/native-chat-permission-mode-labels';
import { NATIVE_CHAT_SESSION_OPTION_COPY as COPY, nativeChatLevelLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels';
import { DefaultPin, EffortSegments, ModelChoiceList, OptionSelect } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { useOrcaComposer } from '@elmo/orca-client/orca-live';
import { useJournalContextFacts } from '@elmo/orca-client/live-usage';
import { chatContextUsage } from '@elmo/orca-chat/generated/chat.js';
import { ChatContextUsage } from './ChatContextUsage';
import { Popover, usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { Tooltip } from '@elmo/ui/Tooltip';
import {
  readAgentSwitchChoices,
  setAgentPick,
  useAgentPick,
  type AgentPick,
  type AgentPickRequest,
  type AgentSwitchChoices,
} from '@elmo/orca-client/agent-pick';
import { workspaceModels, type ModelChoice } from '@elmo/orca-client/chat-lifecycle-api';
import {
  cliUpdateFailure,
  cliUpdatePromptView,
  cliUpdateViewFor,
  pendingSwitchNotice,
  resolveModelCliUpdatePrompt,
  sessionCliUpdateFromView,
  structuredAgentLabel,
  type AgentCliUpdateCheckResult,
  type CliUpdatePromptView,
  type CliUpdateRun,
} from '@elmo/orca-chat/generated/chat.js';
import { useCliUpdate } from '@elmo/orca-client/cli-update';
import { WarningCircle } from '@phosphor-icons/react';

type OnSet = (key: ChatOptionKey, value: string) => void;

export { modelMatches } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';

function currentModelOf(options: ChatSettingsOptions): ChatModelOption | null {
  return options.models.find((m) => m.id === options.model) ?? null;
}

function effortsOf(model: ChatModelOption | null): readonly { value: string; label: string }[] {
  if (!model) return [];
  return model.effortOptions?.length ? model.effortOptions : model.efforts.map((value) => ({ value, label: value }));
}

// ── the permission picker (left) ───────────────────────────────────────────

/** Orca's list: one radio row per mode, its icon and name, one line of description. Exported for tests. */
export function PermissionModeList({
  modes,
  agent,
  current,
  disabled,
  onSelect,
}: {
  modes: readonly AgentChatPermissionMode[];
  agent?: string | null;
  current: string | null | undefined;
  disabled: boolean;
  onSelect: (mode: AgentChatPermissionMode) => void;
}) {
  return (
    <div role="radiogroup" aria-label={NATIVE_CHAT_PERMISSION_PICKER_TITLE} aria-busy={disabled} data-surface-human-only="">
      {modes.map((mode) => {
        const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode];
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={current === mode}
            disabled={disabled}
            className="fm-menu-radio"
            data-mode={mode}
            onClick={() => onSelect(mode)}
          >
            <span className="fm-menu-radio-body">
              <span className="fm-permission-name">
                <Icon aria-hidden="true" />
                {nativeChatPermissionModeLabel(mode)}
              </span>
            </span>
            {current === mode ? <Check className="fm-menu-radio-check" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** Another app's chat: Orca's list, its rows the app's own choices and words. Exported for tests. */
export function AppPermissionList({
  setting,
  disabled,
  onSelect,
}: {
  setting: ChatOwnSetting;
  disabled: boolean;
  onSelect: (value: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={NATIVE_CHAT_PERMISSION_PICKER_TITLE} aria-busy={disabled} data-surface-human-only="">
      {setting.choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          role="radio"
          aria-checked={setting.value === choice.value}
          disabled={disabled || !setting.editable}
          className="fm-menu-radio"
          data-mode={choice.value}
          onClick={() => onSelect(choice.value)}
        >
          <span className="fm-menu-radio-body">
            <span className="fm-permission-name">{choice.label}</span>
          </span>
          {setting.value === choice.value ? <Check className="fm-menu-radio-check" aria-hidden="true" /> : null}
        </button>
      ))}
    </div>
  );
}

/** What the chip says for another app's chat: its current choice in the app's words; null for Orca's. Exported for
 *  tests. */
export function appPermissionLabel(options: ChatSettingsOptions): string | null {
  const setting = options.permission;
  if (!setting) return null;
  return setting.choices.find((choice) => choice.value === setting.value)?.label ?? setting.value ?? setting.title;
}

/** The app's own message box picked a permission (AppBox.tsx). */
export const PERMISSION_CHOSEN = 'fire:permission';

export function ChatPermissionPicker({ options, pending, onSet, onOpen }: {
  options: ChatSettingsOptions; pending: ChatOptionKey | null; onSet: OnSet; onOpen: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = usePopover(trigger, touchLayout() ? 'start' : 'center', 288);
  const modes = (options.permissionModes ?? []).filter(isAgentChatPermissionMode);
  useEffect(() => {
    if (popover.open) popover.panel.current?.querySelector<HTMLElement>('[aria-checked="true"], button:not(:disabled)')?.focus();
  }, [popover.open, popover.panel]);
  const own = options.permission;
  // Fire for iPhone's and iPad's own message box shows these choices itself (native-box/dock-state.ts): the trigger says
  // them, and hears the one the user picked there. No value: they are being opened.
  const chosen = useRef<(value: string | null) => void>(() => {});
  chosen.current = (value) => {
    if (value === null) onOpen();
    else if (pending !== 'permissionMode' && value !== (own?.choices.length ? own.value : options.permissionMode)) onSet('permissionMode', value);
  };
  const shown = modes.length > 0 || !!own?.choices.length;
  useEffect(() => {
    const node = trigger.current;
    const hear = (event: Event) => chosen.current((event as CustomEvent<string | null>).detail);
    node?.addEventListener(PERMISSION_CHOSEN, hear);
    return () => node?.removeEventListener(PERMISSION_CHOSEN, hear);
  }, [shown]);
  if (own && own.choices.length > 0) {
    const label = appPermissionLabel(options) ?? NATIVE_CHAT_PERMISSION_PICKER_TITLE;
    return (
      <>
        <button
          ref={trigger}
          type="button"
          className="fm-picker-trigger fm-permission-trigger"
          aria-label={`${NATIVE_CHAT_PERMISSION_PICKER_TITLE} ${label}`}
          aria-haspopup="dialog"
          aria-expanded={popover.open}
          title={own.title}
          data-choices={JSON.stringify(own.choices.map(({ value, label }) => ({ id: value, name: label, mode: '', chosen: value === own.value, on: own.editable && pending !== 'permissionMode' })))}
          onClick={() => {
            if (!popover.open) onOpen();
            popover.setOpen((was) => !was);
          }}
        >
          <SlidersHorizontal aria-hidden="true" />
          <span className="fm-picker-trigger-label">{label}</span>
          <CaretDown className="fm-picker-chevron" aria-hidden="true" />
        </button>
        {popover.open ? (
          <Popover fixedSize onClose={() => popover.close()} title={NATIVE_CHAT_PERMISSION_PICKER_TITLE} icon={<ShieldCheck aria-hidden="true" />} place={popover.place} panel={popover.panel} label={NATIVE_CHAT_PERMISSION_PICKER_TITLE} className="fm-popover--menu">
            <AppPermissionList
              setting={own}
              disabled={pending === 'permissionMode'}
              onSelect={(value) => {
                if (value !== own.value) onSet('permissionMode', value);
                if (touchLayout()) popover.close();
              }}
            />
          </Popover>
        ) : null}
      </>
    );
  }
  if (modes.length === 0) return null;
  const current = options.permissionMode;
  const known = isAgentChatPermissionMode(current) ? current : null;
  const Icon = known ? NATIVE_CHAT_PERMISSION_MODE_ICONS[known] : SlidersHorizontal;
  const label = nativeChatPermissionCurrentLabel(current);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="fm-picker-trigger fm-permission-trigger"
        data-mode={known ?? undefined}
        aria-label={`${NATIVE_CHAT_PERMISSION_PICKER_TITLE} ${label}`}
        aria-haspopup="dialog"
        aria-expanded={popover.open}
        title={NATIVE_CHAT_PERMISSION_PICKER_TITLE}
        data-choices={JSON.stringify(modes.map((mode) => ({ id: mode, name: nativeChatPermissionModeLabel(mode), mode, chosen: mode === current, on: pending !== 'permissionMode' })))}
        onClick={() => {
          if (!popover.open) onOpen();
          popover.setOpen((was) => !was);
        }}
      >
        <Icon aria-hidden="true" />
        <span className="fm-picker-trigger-label">{label}</span>
        <CaretDown className="fm-picker-chevron" aria-hidden="true" />
      </button>
      {popover.open ? (
        <Popover fixedSize onClose={() => popover.close()} title={NATIVE_CHAT_PERMISSION_PICKER_TITLE} icon={<ShieldCheck aria-hidden="true" />} place={popover.place} panel={popover.panel} label={NATIVE_CHAT_PERMISSION_PICKER_TITLE} className="fm-popover--menu">
          <PermissionModeList
            modes={modes}
            agent={options.agent}
            current={current}
            disabled={pending === 'permissionMode'}
            onSelect={(mode) => {
              if (mode !== current) onSet('permissionMode', mode);
              if (touchLayout()) popover.close();
            }}
          />
        </Popover>
      ) : null}
    </>
  );
}

// ── the model picker (right) ───────────────────────────────────────────────

/** Orca's model popover body: search, then the models, the current one with its own settings on its row (its effort,
 *  its speed, the app's settings, each a compact select). Exported for tests. */
export function ModelPanel({
  options,
  pending,
  onSet,
  onClose,
  top,
}: {
  options: ChatSettingsOptions;
  pending: ChatOptionKey | null;
  onSet: OnSet;
  onClose: () => void;
  /** The CLI update section above the models (useCliUpdateTop). */
  top?: (query: string) => ReactNode;
}) {
  const labelId = useId();
  const model = currentModelOf(options);
  const efforts = effortsOf(model);
  const preference = options.settings?.find(setting => setting.key === 'remember:model');
  const [remember, setRemember] = useState(false);
  const own = (options.settings ?? []).filter(setting => setting !== preference && setting.choices.length > 0);
  const savedLabel = options.models.find(entry => entry.id === preference?.value)?.label || preference?.value;
  // Fire's default for new chats of this app: a pin per model, and one for the effort.
  const pins = Boolean(options.pinsDefault);
  const defaultModel = options.models.find((m) => m.isDefault)?.id ?? null;
  const defaultEffort = options.pinned?.effort ?? model?.defaultEffort ?? null;
  const effortLabel = efforts.find((level) => level.value === options.effort)?.label ?? options.effort ?? '';
  const settings = efforts.length > 0 || model?.supportsFastMode || own.length > 0 ? (
    <>
      {efforts.length > 0 ? (
        <OptionSelect
          title={COPY.effort}
          choices={efforts.map((level) => ({ value: level.value, label: nativeChatLevelLabel(level.value, level.label) }))}
          value={options.effort}
          busy={pending === 'effort'}
          onChoose={(value) => {
            if (value !== options.effort) onSet('effort', value);
            if (touchLayout()) onClose();
          }}
        />
      ) : null}
      {efforts.length > 0 && pins && options.effort ? (
        <DefaultPin
          pinned={options.effort === defaultEffort}
          what={`${effortLabel} effort`}
          disabled={pending === 'default:effort'}
          onPin={() => onSet('default:effort', options.effort as string)}
        />
      ) : null}
      {model?.supportsFastMode ? (
        <OptionSelect
          title={COPY.speed}
          choices={[{ value: 'false', label: COPY.standard }, { value: 'true', label: COPY.fast }]}
          value={options.fastMode ? 'true' : 'false'}
          busy={pending === 'fastMode'}
          onChoose={(value) => value !== (options.fastMode ? 'true' : 'false') && onSet('fastMode', value)}
        />
      ) : null}
      {own.map((setting) => (
        <OptionSelect
          key={setting.key}
          title={setting.title}
          choices={setting.choices}
          value={setting.value}
          disabled={!setting.editable}
          busy={pending === setting.key}
          humanOnly={setting.key === 'mode'}
          onChoose={(value) => {
            if (value !== setting.value) onSet(setting.key, value);
          }}
        />
      ))}
    </>
  ) : null;
  // The current model's row carries its settings; a chat whose model isn't in the list keeps them in a row under it.
  const onRow = options.models.some((m) => m.id === options.model);
  return (
    <>
      <ModelChoiceList
        models={options.models}
        current={options.model}
        top={top}
        busy={pending === 'model' || pending === 'default:model' || pending === 'remember:model'}
        currentControls={onRow ? settings : null}
        // Orca: a model other than the current one; the list stays open.
        onChoose={options.modelEditable === false ? undefined : (id) => {
          if (remember && preference?.editable) {
            onSet(preference.key, id);
            if (touchLayout()) onClose();
          } else {
            if (id !== options.model) onSet('model', id);
            if (preference && touchLayout()) onClose();
          }
        }}
        {...(pins ? { defaultId: defaultModel, onPin: (id: string) => onSet('default:model', id) } : {})}
      />
      {preference ? (
        <div className="fm-option-rows">
          <div className="fm-option-row">
            <span id={`${labelId}-remember`}>{preference.title}</span>
            <EffortSegments
              labelledBy={`${labelId}-remember`}
              efforts={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]}
              current={remember ? 'on' : 'off'}
              disabled={!preference.editable || pending !== null}
              onChoose={value => setRemember(value === 'on')}
            />
          </div>
          {savedLabel ? <div className="fm-option-row"><span>Saved model</span><span>{savedLabel}</span></div> : null}
        </div>
      ) : null}
      {!onRow && settings ? (
        <div className="fm-option-rows">
          <div className="fm-option-row fm-model-controls">{settings}</div>
        </div>
      ) : null}
    </>
  );
}

// ── agent switching (Orca 1.4.309) ─────────────────────────────────────────
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatHarnessSwitcherPopover.tsx
//     (the switcher: the agents in a rail beside the models; a pick of another agent waits for the next message,
//      the running agent's applies now; the picker locks while a write is in flight)
//   src/renderer/src/components/agent/AgentPickerAgentRail.tsx, AgentPickerRailTab.tsx (the rail: one icon tab per
//     agent, its name in a tooltip at its side, arrows move between tabs; picking a tab only browses it)
//   src/renderer/src/components/native-chat/session/options/controls/HarnessPendingSwitchNotice.tsx (the footer)
// Changes: Fire's popover and tokens; the browsed agent's models come from the engine (/api/workspaces/models), its
// efforts on its picked model's row; the pick is the engine's (@elmo/orca-client/agent-pick). With one agent, or an Orca
// that can't switch, the popover is the model panel alone, as before.

/** The rail's tabs: Orca's vertical tablist, arrows and Home/End moving between them. Exported for tests. */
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

/** Another agent's pane: its models, the picked one with its efforts on its row; a model pick waits for the next message.
 *  Exported for tests. */
export function PickedAgentPanel({ agent, models, pick, busy, onPick, onClose, top }: {
  agent: string; models: readonly ModelChoice[] | null; pick: AgentPick | null; busy: boolean;
  onPick: (request: AgentPickRequest) => Promise<void>; onClose: () => void; top?: (query: string) => ReactNode;
}) {
  const mine = pick?.agent === agent ? pick : null;
  const chosenId = mine?.options?.model ?? null;
  const chosen = models?.find((model) => model.id === chosenId) ?? null;
  const request = (model: ModelChoice, effort?: string): AgentPickRequest => ({
    agent,
    options: { model: model.id, ...(effort ? { effort } : {}) },
    modelLabel: model.label || model.id,
  });
  if (models === null) return <div className="fm-model-empty">Loading models</div>;
  return (
    <ModelChoiceList models={models} current={chosenId} busy={busy} top={top}
      // The picked model's efforts on its row; a level closes the picker (Orca: effort is the last thing set before typing).
      currentControls={chosen && chosen.efforts.length > 0 ? (
        <OptionSelect title={COPY.effort}
          choices={chosen.efforts.map((level) => ({ value: level.value, label: nativeChatLevelLabel(level.value, level.label) }))}
          value={mine?.options?.effort ?? chosen.defaultEffort} busy={busy}
          onChoose={(value) => void onPick(request(chosen, value)).then(() => { if (touchLayout()) onClose(); })} />
      ) : null}
      // Orca: a model pick of another agent is saved for the next message; the list stays open.
      onChoose={(id) => {
        const model = models.find((entry) => entry.id === id);
        if (model && id !== chosenId) void onPick(request(model));
      }} />
  );
}

/** The footer while another agent is picked for the next message, with its Cancel (HarnessPendingSwitchNotice). */
export function PendingSwitchNotice({ pick, busy, onCancel }: { pick: AgentPick | null; busy: boolean; onCancel: () => void }) {
  if (!pick) return null;
  return (
    <div className="fm-switch-notice" role="status">
      <span>{pendingSwitchNotice(pick.agent)}</span>
      <button type="button" className="fm-switch-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  );
}

// ── the CLI update section (NativeChatModelCliUpdatePrompt.tsx) ─────────────

const COPIED_MS = 1200;

/** The section's rows and its one button; the failure's details open under it (Orca: a dialog). Exported for tests. */
export function CliUpdatePrompt({ view, failure, onRun, onCopy }: {
  view: CliUpdatePromptView;
  failure: ReturnType<typeof cliUpdateFailure> | null;
  onRun: () => void;
  onCopy: (command: string) => Promise<boolean>;
}) {
  const [copied, setCopied] = useState(false);
  const [details, setDetails] = useState(false);
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A copy that answers after the command changed says nothing (NativeChatModelCliUpdatePrompt.tsx:84-94).
  useEffect(() => {
    generation.current += 1;
    setCopied(false);
    clearTimeout(timer.current);
    return () => { generation.current += 1; clearTimeout(timer.current); };
  }, [view.copy]);
  useEffect(() => { if (!view.failed) setDetails(false); }, [view.failed]);
  // Enter on the section's buttons stays with them (Orca keeps it from the list's own selection).
  const stopEnter = (event: ReactKeyboardEvent) => { if (event.key === 'Enter') event.stopPropagation(); };
  const label = view.action === 'copy' ? (copied ? 'Copied' : view.actionLabel) : view.actionLabel;
  const button = view.action === 'open' && view.url ? (
    <a className="fm-cli-update-action" href={view.url} target="_blank" rel="noopener noreferrer" onKeyDown={stopEnter}>{label}</a>
  ) : view.action ? (
    <button type="button" className="fm-cli-update-action" disabled={view.busy} onKeyDown={stopEnter}
      // Update runs the CLI's own updater on this computer: the user's own press (an agent's is refused).
      {...(view.action === 'run' ? { 'data-surface-human-only': '' } : {})}
      onClick={(event) => {
        event.stopPropagation();
        if (view.action === 'copy' && view.copy) {
          const mine = ++generation.current;
          void onCopy(view.copy).then((done) => {
            if (!done || generation.current !== mine) return;
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), COPIED_MS);
          });
        } else if (view.action === 'run') {
          onRun();
        }
      }}>
      <span aria-live={view.action === 'copy' || view.busy ? 'polite' : undefined}>{label}</span>
    </button>
  ) : null;
  return (
    <div className="fm-cli-update" data-cli-update-prompt={view.agent}>
      <div className="fm-cli-update-head">
        <span className="fm-cli-update-heading" title={view.heading}>{view.heading}</span>
        {button || view.failed ? (
          <span className="fm-cli-update-actions">
            {button}
            {view.failed ? (
              <Tooltip label={view.failedTooltip}>
                <button type="button" className="fm-cli-update-failed" aria-label={view.failedLabel}
                  aria-expanded={details} onKeyDown={stopEnter}
                  onClick={(event) => { event.stopPropagation(); setDetails((open) => !open); }}>
                  <WarningCircle aria-hidden="true" />
                </button>
              </Tooltip>
            ) : null}
          </span>
        ) : null}
      </div>
      {view.models.map((model) => (
        <div key={model.id} className="fm-cli-update-model" aria-disabled="true" data-cli-update-model={model.id}>
          <span>{model.name}</span>
        </div>
      ))}
      {details && failure ? (
        <div className="fm-cli-update-failure" role="alert">
          <strong>{failure.title}</strong>
          <span>{failure.description}</span>
          <pre>{failure.error}</pre>
          <button type="button" className="fm-cli-update-action" data-surface-human-only=""
            onClick={(event) => { event.stopPropagation(); setDetails(false); onRun(); }}>
            {failure.tryAgain}
          </button>
        </div>
      ) : null}
    </div>
  );
}

const copyCommand = (command: string) => navigator.clipboard.writeText(command).then(() => true, () => false);

/** The section for the agent a pane shows, as the list's `top`: the host's answer, the models the CLI already lists
 *  left out (NativeChatModelCombobox.tsx:91), and the list's search (NativeChatHarnessSwitcherPopover.tsx:218-236). */
function useCliUpdateTop(sessionId: string | undefined, agent: string | undefined, listed: readonly string[]) {
  const { answer, run, start } = useCliUpdate(sessionId, agent);
  const listedKey = listed.join('\n');
  const cli = useMemo(() => {
    const orcaRun: CliUpdateRun | null = run ? { phase: run.phase, output: run.output, command: run.command } : null;
    const view = agent ? cliUpdateViewFor(answer as AgentCliUpdateCheckResult | null, agent, orcaRun) : null;
    return { view, session: sessionCliUpdateFromView(view) };
  }, [answer, run, agent]);
  const ids = useMemo(() => new Set(listedKey ? listedKey.split('\n') : []), [listedKey]);
  if (!cli.session) return undefined;
  const session = cli.session;
  return (query: string) => {
    const match = resolveModelCliUpdatePrompt(session, ids, query);
    if (!match) return null;
    const failure = run?.phase === 'failed' ? cliUpdateFailure(session.agent, { phase: 'failed', output: run.output, command: run.command }, cli.view?.update ?? null) : null;
    return <CliUpdatePrompt view={cliUpdatePromptView(match, session)} failure={failure} onRun={() => void start()} onCopy={copyCommand} />;
  };
}

/** The model popover with Orca's agent switcher around it: the rail, the browsed agent's pane, the pending notice. */
function AgentSwitcher({ sessionId, options, pending, onSet, onClose }: {
  sessionId: string; options: ChatSettingsOptions; pending: ChatOptionKey | null; onSet: OnSet; onClose: () => void;
}) {
  const picked = useAgentPick(sessionId)?.pick ?? null;
  const [choices, setChoices] = useState<AgentSwitchChoices | null>(null);
  const [browsed, setBrowsed] = useState<string | null>(null);
  const [models, setModels] = useState<Readonly<Record<string, readonly ModelChoice[]>>>({});
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readAgentSwitchChoices(sessionId).then((read) => {
      if (!live) return;
      setChoices(read);
      // Orca opens on the picked agent, else the running one.
      setBrowsed(read.pick?.agent ?? read.activeAgent);
    }, () => {});
    return () => { live = false; };
  }, [sessionId]);
  const running = choices?.activeAgent ?? '';
  const worktree = choices?.worktree ?? null;
  useEffect(() => {
    if (!browsed || browsed === running || !worktree || models[browsed]) return;
    let live = true;
    workspaceModels(worktree, browsed).then((read) => { if (live) setModels((was) => ({ ...was, [browsed]: read })); },
      () => { if (live) setModels((was) => ({ ...was, [browsed]: [] })); });
    return () => { live = false; };
  }, [browsed, running, worktree, models]);
  const pick = async (request: AgentPickRequest) => {
    setWriting(true);
    setError(null);
    try {
      await setAgentPick(sessionId, request);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      throw failure;
    } finally {
      setWriting(false);
    }
  };
  const switches = Boolean(choices?.supported && running && choices.agents.length > 1 && choices.agents.includes(running));
  // The CLI update section asks about the agent the pane shows (NativeChatHarnessSwitcherPopover.tsx:196-236).
  const shown = switches && browsed ? browsed : running || undefined;
  const listed = shown && shown !== running ? (models[shown] ?? []).map((model) => model.id) : options.models.map((model) => model.id);
  const top = useCliUpdateTop(sessionId, shown, listed);
  const own = (
    <ModelPanel options={options} pending={pending} onClose={onClose} top={shown === running ? top : undefined}
      onSet={(key, value) => {
        // Orca: a pick in the running agent's pane clears a waiting pick of another agent, then applies now.
        if (picked && key === 'model') void pick({ agent: running }).then(() => onSet(key, value), () => {});
        else onSet(key, value);
      }} />
  );
  if (!switches || !browsed) return own;
  return (
    <div className="fm-agent-switcher">
      <div className="fm-agent-switcher-body">
        <AgentRail agents={choices!.agents} browsed={browsed} running={running} picked={picked?.agent ?? null}
          disabled={writing} onBrowse={setBrowsed} />
        <div className="fm-agent-pane" role="tabpanel" aria-label={structuredAgentLabel(browsed)}>
          {browsed === running ? own : (
            <PickedAgentPanel key={browsed} agent={browsed} models={models[browsed] ?? null} pick={picked}
              busy={writing} onPick={pick} onClose={onClose} top={top} />
          )}
        </div>
      </div>
      {error ? <div className="fm-switch-notice" role="alert">{error}</div> : null}
      <PendingSwitchNotice pick={picked} busy={writing} onCancel={() => void pick({ agent: running }).catch(() => {})} />
    </div>
  );
}

/**
 * The model's name on Fire's trigger: Orca's label for the current model (as Orca's own composer shows it),
 * else the id. The label in Fire's capitals; the raw id stays in the hover title.
 * Exported for tests.
 */
export function modelTriggerLabel(options: ChatSettingsOptions): string | null {
  if (!options.model) return null;
  const label = options.models.find((model) => model.id === options.model)?.label?.trim();
  return label || options.model;
}

/** Remove a repeated app word, or a prefix shared by all of this app's model names (one name alone shares nothing). */
export function modelShorthand(label: string, agentLabel: string, modelLabels: readonly string[]): string {
  const leading = label.match(/^([^\s-]+)[\s-]+(.+)$/);
  if (!leading) return label;
  const word = leading[1].toLowerCase();
  const appWords = agentLabel.toLowerCase().split(/[\s-]+/);
  const common = modelLabels.length > 1 && modelLabels.every(name =>
    name.match(/^([^\s-]+)[\s-]+.+$/)?.[1].toLowerCase() === word);
  return appWords.includes(word) || common ? leading[2] : label;
}

/** The effort beside the model's name; not when the name already says it ("Default (recommended)", "default"). */
function triggerEffort(options: ChatSettingsOptions): string | null {
  return options.effort === 'default' && /\bdefault\b/i.test(modelTriggerLabel(options) ?? '') ? null : options.effort;
}

/** What Fire's trigger shows after the model id: the effort rung, and fast when it's on. Exported for tests. */
export function modelTriggerFacts(options: ChatSettingsOptions): string[] {
  return [triggerEffort(options), options.fastMode ? COPY.fast.toLowerCase() : null].filter((v): v is string => Boolean(v));
}

/**
 * The model picker in Fire's spot: Fire's own trigger (SovereignAgentModelSelector.tsx:209-243, the model id
 * and its effort rung in the composer chrome, with Fire's disclosure chevron), centred at the bottom of the
 * composer, opening Orca's compact model popover above it.
 */
/**
 * The trigger's words while another agent is picked for the next message (Orca's NativeChatSessionOptionPickers.tsx
 * :147-157 and sessionOptionTriggerCopy): the picked model's name, else the agent's; its effort; the agent and the
 * effort in the hover title; the pending line as the description. Exported for tests.
 */
export function pickedTriggerCopy(pick: AgentPick) {
  const agent = structuredAgentLabel(pick.agent);
  const label = pick.modelLabel ?? pick.options?.model ?? agent;
  const effort = pick.options?.effort && pick.options.effort !== 'default' ? pick.options.effort : null;
  return {
    label,
    facts: effort ? [effort] : [],
    title: [label, agent !== label ? agent : null, effort].filter(Boolean).join(' · '),
    description: pendingSwitchNotice(pick.agent),
  };
}

function ChatModelPicker({ sessionId, options, pending, onSet, agentLabel, live, loadChoices }: {
  sessionId: string | null | undefined; options: ChatSettingsOptions; pending: ChatOptionKey | null; onSet: OnSet;
  agentLabel: string; live: boolean; loadChoices: () => Promise<void>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = usePopover(trigger, 'center', 396);
  // Agent switching is Orca's own chats' (live): another app's chat keeps the model panel alone.
  const switchable = live && sessionId ? sessionId : null;
  const picked = useAgentPick(switchable)?.pick ?? null;
  useEffect(() => {
    if (popover.open) popover.panel.current?.querySelector<HTMLElement>('input')?.focus();
  }, [popover.open, popover.panel]);
  if (options.models.length === 0 && !options.model && !options.modelChoices && !picked) return null;
  const switched = picked ? pickedTriggerCopy(picked) : null;
  const facts = switched?.facts ?? modelTriggerFacts(options);
  const label = switched?.label ?? modelTriggerLabel(options) ?? (live ? COPY.model : null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="sovereign-model-selector-trigger fm-model-trigger"
        aria-label={`Model and reasoning effort for ${agentLabel}`}
        aria-haspopup="dialog"
        aria-expanded={popover.open}
        {...(switched ? { 'aria-description': switched.description } : {})}
        title={switched?.title ?? [options.model, triggerEffort(options), options.fastMode ? COPY.fastMode : null].filter(Boolean).join(' · ')}
        onClick={() => {
          if (!popover.open) void loadChoices();
          popover.setOpen((was) => !was);
        }}
      >
        {options.model || switched ? <>
          <span className="fm-model-label-full">{label}</span>
          <span className="fm-model-label-short" aria-hidden="true">{switched ? label : label && modelShorthand(label, agentLabel, options.models.map(model => model.label || model.id))}</span>
        </> : null}
        {facts.map((fact) => (
          <small key={fact}>{fact}</small>
        ))}
        <SemanticIcon name="disclosure" className="sovereign-model-selector-chevron" />
      </button>
      {popover.open ? (
        <Popover fixedSize onClose={() => popover.close()} title={COPY.model} icon={<Brain aria-hidden="true" />} place={popover.place} panel={popover.panel} label={COPY.model} className="fm-popover--model">
          {switchable ? (
            <AgentSwitcher sessionId={switchable} options={options} pending={pending} onSet={onSet} onClose={() => popover.close()} />
          ) : (
            <ModelPanel options={options} pending={pending} onSet={onSet} onClose={() => popover.close()} />
          )}
        </Popover>
      ) : null}
    </>
  );
}

// ── the composer's bottom row ──────────────────────────────────────────────

export type ChatComposerPickersProps = Readonly<{ sessionId: string | null | undefined; agentLabel: string }>;

/**
 * Fire's model slot: Orca's permission picker on its left; in Fire's own spot, centred, Fire's context wheel
 * (opening Orca's context card) just left of the model trigger (opening Orca's model popover). Fire's rule:
 * with nothing to show, nothing is drawn.
 */
export function ChatComposerPickers({ sessionId, agentLabel }: ChatComposerPickersProps) {
  const { options, pending, error, set, loadChoices, refreshPermissions } = useChatSettings(sessionId);
  const onSet: OnSet = (key, value) => void set(key, value);
  const facts = useJournalContextFacts(sessionId);
  const orcaComposer = useOrcaComposer(sessionId);
  if (!options) return null;
  // Orca 1.4.309's selector: the host's whole-journal answer and the latest turn's facts, the newest of each part.
  const context = chatContextUsage(options.contextUsage, facts);
  const planning = orcaComposer && options.planSupported && options.interactionMode === 'plan';
  if (!options.model && !context && !(options.permissionModes ?? []).length && !options.permission && !planning) return null;
  return (
    <div className="sovereign-model-selector fm-composer-pickers" role="group" aria-label={`Chat settings for ${agentLabel}`}>
      <div className="fm-composer-pickers-start">
        <ChatPermissionPicker options={options} pending={pending} onSet={onSet} onOpen={refreshPermissions} />
        {planning ? (
          // Orca's NativeChatComposerPlanChip: the exit action takes the place of the icon on hover.
          <button type="button" className="fm-picker-trigger fm-plan-chip" title="Exit plan mode" aria-label="Exit plan mode" disabled={pending === 'interactionMode'}
            onClick={(event) => {
              onSet('interactionMode', 'default');
              event.currentTarget.closest('form')?.querySelector('textarea')?.focus();
            }}>
            <PencilRuler aria-hidden="true" /><X aria-hidden="true" /><span>Plan</span>
          </button>
        ) : null}
      </div>
      <div className="fm-composer-pickers-centre">
        <ChatContextUsage usage={context} />
        <ChatModelPicker key={sessionId} sessionId={sessionId} options={options} pending={pending} onSet={onSet} agentLabel={agentLabel}
          live={orcaComposer} loadChoices={loadChoices} />
      </div>
      <div className="fm-composer-pickers-end">
        {error ? (
          <span className="fm-picker-error" role="alert" title={error}>
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
