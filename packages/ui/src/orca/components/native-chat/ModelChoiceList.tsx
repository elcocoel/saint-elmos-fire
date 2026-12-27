// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatModelCombobox.tsx
//     (search, then the models with the host's one-line description and a check slot; modelChoiceFilter)
//   src/renderer/src/components/native-chat/session/options/controls/NativeChatSessionOptionRows.tsx
//     (the Effort levels as a segmented group with short names)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the model list and the effort segments as shared overlay pieces, so the
//   composer's model popover (ChatSettingsPicker) and the New chat dialog (lifecycle/NewChatDialog) draw the
//   same list; cmdk and ToggleGroup replaced by plain elements with the same structure; styles are
//   orca/native-chat.css (.fm-model-*, .fm-segmented) on the overlay tokens.
// Changes: an optional "make default" pin per model (DefaultPin), the
//   default for new chats of the app, which Fire holds (Orca keeps its per-agent default in its settings).
// Changes: the model popover's rows (`current`): each model a row box, and the current model's own settings (its
//   effort, speed and the app's settings) inline on its row instead of in rows under the list (ChatSettingsPicker).
// Changes: where the app takes a name it doesn't list (`typed`), the search is the field to type it in: a name no model
//   has is a row of its own, "Use <name>", and so is the chosen one.
'use client';

import { useState, type MouseEvent, type ReactNode } from 'react';
import { CaretDown, Check, MagnifyingGlass, PushPin } from '@phosphor-icons/react';

import { NATIVE_CHAT_SESSION_OPTION_COPY as COPY, nativeChatLevelLabel, nativeChatLevelShortLabel } from '../../shared/native-chat-session-option-labels';

export type ModelChoice = Readonly<{ id: string; label: string; description?: string | null; isDefault?: boolean }>;

/** Orca's modelChoiceFilter: every typed word must appear somewhere in the id, label or description. */
export function modelMatches(model: { id: string; label: string; description?: string | null }, search: string): boolean {
  const haystack = `${model.id} ${model.label} ${model.description ?? ''}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((term) => haystack.includes(term));
}

/** Search, then the models with their one line and the current one ticked. */
export function ModelChoiceList({
  models: listed,
  current,
  disabled = false,
  busy = false,
  label = COPY.model,
  onChoose,
  defaultId,
  onPin,
  top,
  currentControls,
  typed = false,
  currentPinned,
}: {
  models: readonly ModelChoice[];
  current: string | null | undefined;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  onChoose?: (id: string) => void;
  /** The default for new chats of this app (its pin shows filled); with `onPin`, each row gets its pin. */
  defaultId?: string | null;
  onPin?: (id: string) => void;
  /** Rows above the models for the same search (Orca's CLI update section); while it shows, "no models match" does not. */
  top?: (query: string) => ReactNode;
  /** Given (even empty), each model is a row box, and the current model's row carries these controls after its name. */
  currentControls?: ReactNode;
  /** The app also takes a model it doesn't list, by its name. */
  typed?: boolean;
  /** What the current row's pin keeps, when its controls belong to it ("Opus, High effort"); else the model alone. */
  currentPinned?: string;
}) {
  const [query, setQuery] = useState('');
  const boxed = currentControls !== undefined || !!onPin;
  const has = (name: string) => listed.some((m) => m.id === name || m.label === name);
  const models = typed && current && !has(current) ? [{ id: current, label: current }, ...listed] : listed;
  const shown = models.filter((m) => modelMatches(m, query));
  const name = query.trim();
  const own = typed && onChoose && name && name !== current && !has(name) ? name : null;
  const take = () => {
    if (!own || disabled || busy) return;
    onChoose?.(own);
    setQuery('');
  };
  const above = top?.(query) ?? null;
  return (
    <div className="fm-model-choice">
      <label className="fm-model-search">
        <MagnifyingGlass aria-hidden="true" />
        <input
          type="search"
          value={query}
          placeholder={typed ? COPY.searchOrType : COPY.searchModels}
          aria-label={typed ? COPY.searchOrType : COPY.searchModels}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !own || shown.length > 0) return;
            event.preventDefault();
            take();
          }}
        />
      </label>
      {above}
      <div className="fm-model-list" role="radiogroup" aria-label={label} aria-busy={busy}>
        {shown.length === 0 && above === null && !own ? <div className="fm-model-empty">{COPY.noModelsMatch}</div> : null}
        {shown.map((m) => {
          const isCurrent = m.id === current;
          const item = (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={isCurrent}
              className="fm-model-item"
              disabled={disabled || busy || !onChoose}
              title={m.id}
              onClick={() => onChoose?.(m.id)}
            >
              <span className="fm-model-item-body">
                <span className="fm-model-item-label">{m.label || m.id}</span>
              </span>
              <span className="fm-model-item-check" aria-hidden="true">
                {isCurrent ? <Check /> : null}
              </span>
            </button>
          );
          if (!boxed) return item;
          const controls = isCurrent && currentControls ? <span className="fm-model-controls">{currentControls}</span> : null;
          return (
            <div key={m.id} className="fm-model-row" data-current={isCurrent ? 'true' : undefined}>
              {item}
              {controls}
              {onPin ? (
                <DefaultPin
                  pinned={m.id === defaultId}
                  what={(isCurrent && currentPinned) || m.label || m.id}
                  disabled={disabled || busy}
                  onPin={() => onPin(m.id)}
                />
              ) : null}
            </div>
          );
        })}
        {own ? (
          <div className="fm-model-row">
            <button type="button" className="fm-model-item" disabled={disabled || busy} onClick={take}>
              <span className="fm-model-item-body"><span className="fm-model-item-label">{COPY.useTyped(own)}</span></span>
              <span className="fm-model-item-check" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The "make default" pin: filled on the default for new chats of this app; a press on another makes it the default
 * (Fire's own setting, applied at each new chat; the app's settings are never written). */
export function DefaultPin({
  pinned,
  what,
  disabled = false,
  onPin,
}: {
  pinned: boolean;
  what: string;
  disabled?: boolean;
  onPin: () => void;
}) {
  const words = pinned ? `${what}: the default for new chats` : `Make ${what} the default for new chats`;
  return (
    <button
      type="button"
      className="fm-model-pin"
      aria-pressed={pinned}
      aria-label={words}
      title={words}
      disabled={disabled}
      onClick={() => {
        if (!pinned) onPin();
      }}
    >
      <PushPin weight={pinned ? 'fill' : 'regular'} aria-hidden="true" />
    </button>
  );
}

/** Orca's Effort row: the levels as a segmented group, by their short names. */
export function EffortSegments({
  efforts,
  current,
  labelledBy,
  disabled = false,
  busy = false,
  unavailable = [],
  onChoose,
}: {
  efforts: readonly { value: string; label: string }[];
  /** Options shown but not open now (both sides of a choice stay in view; rule 5). */
  unavailable?: readonly string[];
  current: string | null | undefined;
  labelledBy: string;
  disabled?: boolean;
  busy?: boolean;
  /** The press too, for a choice only the user's own press may make. */
  onChoose: (value: string, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className="fm-segmented" role="radiogroup" aria-labelledby={labelledBy} aria-busy={busy}>
      {efforts.map((level) => (
        <button
          key={level.value}
          type="button"
          role="radio"
          aria-checked={level.value === current}
          title={nativeChatLevelLabel(level.value, level.label)}
          disabled={disabled || busy || unavailable.includes(level.value)}
          onClick={(event) => onChoose(level.value, event)}
        >
          {nativeChatLevelShortLabel(level.value, level.label)}
        </button>
      ))}
    </div>
  );
}

/** One of the current model's settings on its row (the model popover): a compact select, its name as its label and
 *  its title; a value it doesn't offer shows as a dash. A setting the app won't change here shows, not picked. */
export function OptionSelect({
  title,
  value,
  choices,
  disabled = false,
  busy = false,
  humanOnly = false,
  onChoose,
}: {
  title: string;
  value: string | null | undefined;
  choices: readonly { value: string; label: string }[];
  disabled?: boolean;
  busy?: boolean;
  /** The user's own choice: an agent driving the window can't make it (data-surface-human-only). */
  humanOnly?: boolean;
  onChoose: (value: string) => void;
}) {
  const present = choices.some((choice) => choice.value === value);
  return (
    <label className="fm-model-option" title={title} {...(humanOnly ? { 'data-surface-human-only': '' } : {})}>
      <select
        aria-label={title}
        aria-busy={busy}
        value={present ? (value as string) : ''}
        disabled={disabled || busy}
        onChange={(event) => onChoose(event.target.value)}
      >
        {present ? null : <option value="" disabled>—</option>}
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>{choice.label}</option>
        ))}
      </select>
      <CaretDown aria-hidden="true" />
    </label>
  );
}
