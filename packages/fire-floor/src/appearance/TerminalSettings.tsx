import {
  SettingsButton, SettingsChoice, SettingsControls, SettingsNote, SettingsNumber, SettingsSlider, SettingsText,
} from '@elmo/ui/settings/parts';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
// Group and control order from Orca ccd4592, MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type ReactNode } from 'react';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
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
  const defaults = DEFAULT_TERMINAL_PREFERENCES;
  const top: (SettingRow | false | '' | undefined)[] = [
    workspace && import.meta.env.VITE_FIRE_TERMINAL !== 'off' && { kind: 'own', id: 'workspace-terminal', piece: <WorkspaceTerminal key={workspace} workspace={workspace} /> },
    failed && { kind: 'own', id: 'failed', piece: <SettingsNote tone="error">Terminal settings couldn’t be saved.</SettingsNote> },
  ];
  // Appearance: the terminal's look, as its own two sections (text, theme); Inline images is one of its rows.
  if (area === 'appearance') return <TerminalAppearanceSettings before={top} rows={[{ kind: 'switch', name: 'Inline images',
    help: 'Show images that terminal programs print.', on: prefs.inlineImages, set: inlineImages => update({ inlineImages }) }]} />;
  // Daily use: how the terminal behaves, in one card; its rarer keys and scrolling fold away as the card's last row.
  return <SettingsGroups groups={[{ title: 'Terminal', rows: [
    ...top,
    gpu && { kind: 'switch', name: 'GPU acceleration', help: 'Draw the terminal with WebGL when the graphics allow it.',
      on: prefs.gpu !== 'off', set: on => update({ gpu: on ? 'auto' : 'off' }) },
    { kind: 'switch', name: 'Right-click to paste', help: 'A right-click pastes the clipboard into the terminal.',
      on: prefs.rightClickPaste, set: rightClickPaste => update({ rightClickPaste }) },
    { kind: 'switch', name: 'Focus follows mouse', help: 'Pointing at a terminal pane focuses it, without a click.',
      on: prefs.focusFollowsMouse, set: focusFollowsMouse => update({ focusFollowsMouse }) },
    { kind: 'switch', name: 'Copy on select', help: 'Text you select in the terminal is copied right away.',
      on: prefs.copyOnSelect, set: copyOnSelect => update({ copyOnSelect }) },
    { kind: 'switch', name: 'Trim gutter on copy', help: 'Copied agent output loses the indent every line shares.',
      on: prefs.copyTrimsGutter, set: copyTrimsGutter => update({ copyTrimsGutter }) },
    { kind: 'switch', name: 'Let terminal apps copy to the clipboard', help: 'Programs in the terminal can set the clipboard (OSC 52).',
      on: prefs.osc52, set: osc52 => update({ osc52 }) },
    { kind: 'switch', name: 'Scroll to bottom on input', help: 'Typing while scrolled up jumps to the latest output.',
      on: prefs.scrollOnUserInput, set: scrollOnUserInput => update({ scrollOnUserInput }) },
    { kind: 'choice', name: 'Plain click on a link', help: 'Cmd/Ctrl-click always opens it.', options: linkClicks, value: prefs.linkClickBehavior,
      set: value => update({ linkClickBehavior: value as TerminalPreferences['linkClickBehavior'] }) },
    { kind: 'choice', name: 'Middle click on a URL', options: linkClicks, value: prefs.urlMiddleClickBehavior,
      set: value => update({ urlMiddleClickBehavior: value as TerminalPreferences['urlMiddleClickBehavior'] }) },
    { kind: 'control', name: 'Color contrast', help: 'Raise text contrast, or keep the colors terminal programs choose.',
      control: ({ labelId }) => <Contrast labelId={labelId} value={prefs.minimumContrast} update={update} /> },
    { kind: 'fold', name: 'Scrolling and keys', help: mac ? 'Scroll speed, scrollback, word separators and the Option key.' : 'Scroll speed, scrollback and word separators.', rows: [
      { kind: 'action', name: 'Scroll speed', help: 'How far the wheel moves: normally, with the fast key held, and in full-screen apps.', verb: 'Reset', called: 'Reset scroll speed',
        run: () => update({ scrollSpeed: defaults.scrollSpeed, fastScrollSpeed: defaults.fastScrollSpeed, tuiScrollSpeed: defaults.tuiScrollSpeed }) },
      ...speeds.map(({ key, label }): SettingRow => ({ kind: 'range', name: label, called: `${label} scroll speed`, ...TERMINAL_SPEED_LIMITS[key],
        value: prefs[key], text: `${prefs[key]}×`, set: value => update({ [key]: value }) })),
      { kind: 'control', name: 'Scrollback rows', help: 'Lines each terminal keeps to scroll back through.',
        control: ({ labelId }) => <Scrollback labelId={labelId} value={prefs.scrollback} update={update} /> },
      { kind: 'control', name: 'Word separators', help: 'Characters that end a word when you double-click.', control: ({ labelId, helpId }) => <SettingsControls>
        <SettingsText labelledBy={labelId} describedBy={helpId} value={prefs.wordSeparator} spellCheck={false} maxLength={256}
          parse={text => text || defaults.wordSeparator} save={wordSeparator => update({ wordSeparator })} />
        {prefs.wordSeparator !== defaults.wordSeparator && <SettingsButton label="Reset word separators"
          onClick={() => update({ wordSeparator: defaults.wordSeparator })}>Reset</SettingsButton>}
      </SettingsControls> },
      mac && { kind: 'choice', name: 'Option as Alt', help: 'Which Option keys send Alt to the terminal.', options: optionAsAlt, value: prefs.optionAsAlt,
        set: option => update({ optionAsAlt: option as TerminalPreferences['optionAsAlt'] }) },
      mac && { kind: 'switch', name: 'JIS Yen (¥) to Backslash (\\)', help: 'The JIS Yen key sends a backslash.',
        on: prefs.jisYenToBackslash, set: jisYenToBackslash => update({ jisYenToBackslash }) },
    ] },
    { kind: 'own', id: 'sessions', piece: <ManageSessions closeSettings={closeSettings} /> },
  ] }]} />;
}
