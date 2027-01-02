import {
  SettingsButton, SettingsChoice, SettingsControls, SettingsNote, SettingsNumber, SettingsSlider, SettingsText,
} from '@elmo/ui/settings/parts';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
// Group and control order from Orca ccd4592, MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type ReactNode } from 'react';
import { touchLayout } from '@elmo/ui/client-platform';
import { clickKey, shortcutPlatform } from '@elmo/ui/shortcuts';
import {
  DEFAULT_TERMINAL_PREFERENCES, loadTerminalPreferences, setTerminalPreferences, watchTerminalPreferences,
  TERMINAL_SCROLLBACK_LIMITS, TERMINAL_SCROLLBACK_PRESETS, TERMINAL_SPEED_LIMITS, type TerminalPreferences,
} from '@elmo/side-pane/terminal-preferences';
import { settleOrcaTerminalSettings } from '@elmo/side-pane/orca-terminal-settings';
import { WorkspaceTerminal } from './WorkspaceTerminal';
import TerminalAppearanceSettings from './TerminalAppearanceSettings';
import { ManageSessions } from './TerminalSessions';

type Update = (patch: Partial<TerminalPreferences>) => void;
const scrollbackOptions = [
  ...TERMINAL_SCROLLBACK_PRESETS.map(rows => ({ value: String(rows), label: `${rows / 1000}k` })),
  { value: 'custom', label: 'Custom' },
];
const optionAsAlt = [{ value: 'auto', label: 'Auto' }, { value: 'true', label: 'Both' },
  { value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }, { value: 'false', label: 'Off' }];

// Orca's link click choices (BrowserTerminalLinkActionsSetting) and contrast targets (TerminalContrastSetting).
const linkClicks = [{ value: 'actions', label: 'Show actions' }, { value: 'open', label: 'Open link' },
  { value: 'none', label: 'Use default behavior' }];
const contrastTargets = [{ value: 'auto', label: 'Automatic' }, { value: 'off', label: 'Off' }, { value: 'custom', label: 'Custom' }];

function Contrast({ labelId, value, update }: { labelId: string; value: number | null; update: Update }) {
  const choice = value === null ? 'auto' : value === 1 ? 'off' : 'custom';
  const [draft, setDraft] = useState(value ?? 4.5);
  useEffect(() => { if (value !== null) setDraft(value); }, [value]);
  return <SettingsControls>
    <SettingsChoice labelledBy={labelId} options={contrastTargets} value={choice}
      onChange={next => update({ minimumContrast: next === 'auto' ? null : next === 'off' ? 1 : 4.5 })} />
    {choice === 'custom' && <SettingsSlider label="Contrast target" text={`${draft}:1`} min={1} max={21} step={0.5}
      value={draft} onChange={setDraft} onCommit={() => update({ minimumContrast: draft })} />}
  </SettingsControls>;
}

const speeds = [
  { key: 'scrollSpeed', label: 'Normal' }, { key: 'fastScrollSpeed', label: 'Fast' }, { key: 'tuiScrollSpeed', label: 'TUI' },
] as const;

function Scrollback({ labelId, value, update }: { labelId: string; value: number; update: Update }) {
  const preset = scrollbackOptions.some(option => option.value === String(value));
  const [custom, setCustom] = useState(false);
  return <SettingsControls>
    <SettingsChoice labelledBy={labelId} options={scrollbackOptions} value={custom || !preset ? 'custom' : String(value)} onChange={choice => {
      setCustom(choice === 'custom');
      if (choice !== 'custom') update({ scrollback: Number(choice) });
    }} />
    {(custom || !preset) && <SettingsNumber label="Custom scrollback rows" {...TERMINAL_SCROLLBACK_LIMITS} unit="rows" value={value}
      save={rows => { if (rows !== null) update({ scrollback: rows }); }} />}
  </SettingsControls>;
}

export default function TerminalSettings({ workspace, area, closeSettings }: { workspace?: string; navigation?: ReactNode; area: 'daily' | 'appearance'; closeSettings?: () => void }) {
  const platform = shortcutPlatform();
  const [prefs, setPrefs] = useState(() => loadTerminalPreferences(platform));
  const [failed, setFailed] = useState(false);
  useEffect(() => watchTerminalPreferences(platform, setPrefs), [platform]);
  // Orca's served values (trim gutter, scroll on input, scrollback, word separators) are read when the page shows.
  useEffect(() => { void settleOrcaTerminalSettings(platform, true); }, [platform]);
  const update: Update = changes => {
    try { setPrefs(setTerminalPreferences(changes, platform)); setFailed(false); }
    catch { setFailed(true); }
  };
  const gpu = typeof WebGL2RenderingContext !== 'undefined';
  const mac = platform === 'darwin';
  const mouse = !touchLayout(); // kept per device: a finger has no other button and doesn't hover
  const defaults = DEFAULT_TERMINAL_PREFERENCES;
  const top: (SettingRow | false | '' | undefined)[] = [
    workspace && import.meta.env.VITE_FIRE_TERMINAL !== 'off' && { kind: 'own', id: 'workspace-terminal', piece: <WorkspaceTerminal key={workspace} workspace={workspace} /> },
    failed && { kind: 'own', id: 'failed', piece: <SettingsNote tone="error">Not saved</SettingsNote> },
  ];
  // Appearance: the terminal's look, as its own two sections (text, theme); Inline images is one of its rows.
  if (area === 'appearance') return <TerminalAppearanceSettings before={top} rows={[{ kind: 'switch', name: 'Inline images', on: prefs.inlineImages, set: inlineImages => update({ inlineImages }) }]} />;
  // Daily use: how the terminal behaves, in one card; its rarer keys and scrolling fold away as the card's last row.
  return <SettingsGroups groups={[{ title: 'Terminal', rows: [
    ...top,
    gpu && { kind: 'switch', name: 'GPU acceleration',
      on: prefs.gpu !== 'off', set: on => update({ gpu: on ? 'auto' : 'off' }) },
    mouse && { kind: 'switch', name: 'Right-click to paste',
      on: prefs.rightClickPaste, set: rightClickPaste => update({ rightClickPaste }) },
    mouse && { kind: 'switch', name: 'Focus follows mouse',
      on: prefs.focusFollowsMouse, set: focusFollowsMouse => update({ focusFollowsMouse }) },
    { kind: 'switch', name: 'Copy on select',
      on: prefs.copyOnSelect, set: copyOnSelect => update({ copyOnSelect }) },
    { kind: 'switch', name: 'Trim gutter on copy', help: 'Removes the shared indent',
      on: prefs.copyTrimsGutter, set: copyTrimsGutter => update({ copyTrimsGutter }) },
    { kind: 'switch', name: 'Let terminal apps copy to the clipboard',
      on: prefs.osc52, set: osc52 => update({ osc52 }) },
    { kind: 'switch', name: 'Scroll to bottom on input',
      on: prefs.scrollOnUserInput, set: scrollOnUserInput => update({ scrollOnUserInput }) },
    { kind: 'choice', name: 'Plain click on a link', help: mouse ? `${clickKey()}-click always opens it.` : undefined, options: linkClicks, value: prefs.linkClickBehavior,
      set: value => update({ linkClickBehavior: value as TerminalPreferences['linkClickBehavior'] }) },
    mouse && { kind: 'choice', name: 'Middle click on a URL', options: linkClicks, value: prefs.urlMiddleClickBehavior,
      set: value => update({ urlMiddleClickBehavior: value as TerminalPreferences['urlMiddleClickBehavior'] }) },
    { kind: 'control', name: 'Color contrast',
      control: ({ labelId }) => <Contrast labelId={labelId} value={prefs.minimumContrast} update={update} /> },
    { kind: 'fold', name: 'Scrolling and keys', help: mac ? 'Scroll speed, scrollback, word separators and the Option key.' : 'Scroll speed, scrollback and word separators.', rows: [
      { kind: 'action', name: 'Scroll speed', verb: 'Reset', called: 'Reset scroll speed',
        run: () => update({ scrollSpeed: defaults.scrollSpeed, fastScrollSpeed: defaults.fastScrollSpeed, tuiScrollSpeed: defaults.tuiScrollSpeed }) },
      ...speeds.map(({ key, label }): SettingRow => ({ kind: 'range', name: label, called: `${label} scroll speed`, ...TERMINAL_SPEED_LIMITS[key],
        value: prefs[key], text: `${prefs[key]}×`, set: value => update({ [key]: value }) })),
      { kind: 'control', name: 'Scrollback rows',
        control: ({ labelId }) => <Scrollback labelId={labelId} value={prefs.scrollback} update={update} /> },
      { kind: 'control', name: 'Word separators', help: 'Characters that end a word.', control: ({ labelId, helpId }) => <SettingsControls>
        <SettingsText labelledBy={labelId} describedBy={helpId} value={prefs.wordSeparator} spellCheck={false} maxLength={256}
          parse={text => text || defaults.wordSeparator} save={wordSeparator => update({ wordSeparator })} />
        {prefs.wordSeparator !== defaults.wordSeparator && <SettingsButton label="Reset word separators"
          onClick={() => update({ wordSeparator: defaults.wordSeparator })}>Reset</SettingsButton>}
      </SettingsControls> },
      mac && { kind: 'choice', name: 'Option as Alt', options: optionAsAlt, value: prefs.optionAsAlt,
        set: option => update({ optionAsAlt: option as TerminalPreferences['optionAsAlt'] }) },
      mac && { kind: 'switch', name: 'JIS Yen (¥) to Backslash (\\)',
        on: prefs.jisYenToBackslash, set: jisYenToBackslash => update({ jisYenToBackslash }) },
    ] },
    { kind: 'own', id: 'sessions', piece: <ManageSessions closeSettings={closeSettings} /> },
  ] }]} />;
}
