import { SettingsFoldLabel, SettingsPage, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { RangeSlider } from '@elmo/ui/RangeSlider';
// Group and control order from Orca ccd4592, MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useState, type ReactNode } from 'react';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
import {
  DEFAULT_TERMINAL_PREFERENCES, loadTerminalPreferences, setTerminalPreferences, watchTerminalPreferences,
  TERMINAL_SCROLLBACK_LIMITS, TERMINAL_SCROLLBACK_PRESETS, TERMINAL_SPEED_LIMITS, type TerminalPreferences,
} from '@elmo/side-pane/terminal-preferences';
import '@elmo/side-pane/settings-form.css';
import { settleOrcaTerminalSettings } from '@elmo/side-pane/orca-terminal-settings';
import { WorkspaceTerminal } from './WorkspaceTerminal';
import TerminalAppearanceSettings from './TerminalAppearanceSettings';
import { ManageSessions, TerminalLimitRow } from './TerminalSessions';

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

function Contrast({ value, update }: { value: number | null; update: Update }) {
  const choice = value === null ? 'auto' : value === 1 ? 'off' : 'custom';
  const [draft, setDraft] = useState(value ?? 4.5);
  useEffect(() => { if (value !== null) setDraft(value); }, [value]);
  return <SettingsRow label="Color contrast" description="Raise text contrast, or keep the colors terminal programs choose." labelId="fm-terminal-contrast">
    <div className="fm-terminal-inline-field">
      <EffortSegments labelledBy="fm-terminal-contrast" efforts={contrastTargets} current={choice}
        onChoose={next => update({ minimumContrast: next === 'auto' ? null : next === 'off' ? 1 : 4.5 })} />
      {choice === 'custom' && <RangeSlider label="Contrast target" valueText={`${draft}:1`} min={1} max={21} step={0.5}
        value={draft} change={setDraft} commit={() => update({ minimumContrast: draft })} />}
    </div>
  </SettingsRow>;
}

function Switch({ title, description, active, toggle }: { title: string; description?: string; active: boolean; toggle: () => void }) {
  return <SettingsSwitchRow label={title} description={description} checked={active} onToggle={toggle} />;
}

function ScrollSpeed({ prefs, update }: { prefs: TerminalPreferences; update: Update }) {
  const fields = [
    { key: 'scrollSpeed', label: 'Normal' }, { key: 'fastScrollSpeed', label: 'Fast' },
    { key: 'tuiScrollSpeed', label: 'TUI' },
  ] as const;
  return <div className="fm-setting-row fm-terminal-speed fr-row fr-row--stack">
    <div className="fm-option-row">
      <span className="fr-row-text"><span className="fr-row-name">Scroll speed</span>
        <span className="fr-row-detail">How far the wheel moves: normally, with the fast key held, and in full-screen apps.</span></span>
      <button type="button" className="fm-overlay-control" aria-label="Reset scroll speed" onClick={() => update({
        scrollSpeed: DEFAULT_TERMINAL_PREFERENCES.scrollSpeed,
        fastScrollSpeed: DEFAULT_TERMINAL_PREFERENCES.fastScrollSpeed,
        tuiScrollSpeed: DEFAULT_TERMINAL_PREFERENCES.tuiScrollSpeed,
      })}>Reset</button>
    </div>
    <div className="fm-terminal-speed-options">
      {fields.map(({ key, label }) => <label key={key}>
        <span>{label}<output>{prefs[key]}×</output></span>
        <RangeSlider label={`${label} scroll speed`} valueText={`${prefs[key]}×`}
          {...TERMINAL_SPEED_LIMITS[key]} value={prefs[key]} change={value => update({ [key]: value })} />
      </label>)}
    </div>
  </div>;
}

function Scrollback({ value, update }: { value: number; update: Update }) {
  const preset = scrollbackOptions.some(option => option.value === String(value));
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  return <SettingsRow label="Scrollback rows" description="Lines each terminal keeps to scroll back through." labelId="fm-scrollback-label">
    <div className="fm-terminal-row-controls">
      <EffortSegments labelledBy="fm-scrollback-label" efforts={scrollbackOptions}
        current={custom || !preset ? 'custom' : String(value)} onChoose={choice => {
          setCustom(choice === 'custom');
          if (choice !== 'custom') update({ scrollback: Number(choice) });
        }} />
      {(custom || !preset) && <label className="fm-terminal-inline-field">
        <input type="number" className="fm-setting-number" aria-label="Custom scrollback rows"
          {...TERMINAL_SCROLLBACK_LIMITS} value={draft} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          onBlur={event => {
            const number = event.currentTarget.valueAsNumber;
            if (!Number.isFinite(number)) { setDraft(String(value)); return; }
            const bounded = Math.min(TERMINAL_SCROLLBACK_LIMITS.max, Math.max(TERMINAL_SCROLLBACK_LIMITS.min, Math.round(number)));
            setDraft(String(bounded));
            update({ scrollback: bounded });
          }} />
        rows
      </label>}
    </div>
  </SettingsRow>;
}

function WordSeparators({ value, update }: { value: string; update: Update }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const reset = () => {
    setDraft(DEFAULT_TERMINAL_PREFERENCES.wordSeparator);
    update({ wordSeparator: DEFAULT_TERMINAL_PREFERENCES.wordSeparator });
  };
  return <SettingsRow label="Word separators" description="Characters that end a word when you double-click." htmlFor="fm-terminal-word-separators">
    <div className="fm-terminal-inline-field">
      <input id="fm-terminal-word-separators" className="fm-setting-field" value={draft} spellCheck={false} maxLength={256}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
        onBlur={() => { if (draft) update({ wordSeparator: draft }); else reset(); }} />
      {draft !== DEFAULT_TERMINAL_PREFERENCES.wordSeparator &&
        <button type="button" className="fm-overlay-control" aria-label="Reset word separators" onClick={reset}>Reset</button>}
    </div>
  </SettingsRow>;
}

export default function TerminalSettings({ navigation, workspace, area, closeSettings }: { workspace?: string; navigation?: ReactNode; area: 'daily' | 'appearance'; closeSettings?: () => void }) {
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
  const embedded = workspace && import.meta.env.VITE_FIRE_TERMINAL !== 'off' && <WorkspaceTerminal key={workspace} workspace={workspace} />;
  const alert = failed && <p role="alert">Terminal settings couldn’t be saved.</p>;
  // Daily use: how the terminal behaves, in one card; its rarer keys and scrolling fold away as the card's last row.
  if (area === 'daily') return <SettingsPage title="Terminal" navigation={navigation} titleId="fm-terminal-settings" card>
    {embedded}{alert}
    {gpu && <Switch title="GPU acceleration" description="Draw the terminal with WebGL when the graphics allow it."
      active={prefs.gpu !== 'off'} toggle={() => update({ gpu: prefs.gpu === 'off' ? 'auto' : 'off' })} />}
    <Switch title="Right-click to paste" description="A right-click pastes the clipboard into the terminal."
      active={prefs.rightClickPaste} toggle={() => update({ rightClickPaste: !prefs.rightClickPaste })} />
    <Switch title="Focus follows mouse" description="Pointing at a terminal pane focuses it, without a click."
      active={prefs.focusFollowsMouse} toggle={() => update({ focusFollowsMouse: !prefs.focusFollowsMouse })} />
    <Switch title="Copy on select" description="Text you select in the terminal is copied right away."
      active={prefs.copyOnSelect} toggle={() => update({ copyOnSelect: !prefs.copyOnSelect })} />
    <Switch title="Trim gutter on copy" description="Copied agent output loses the indent every line shares."
      active={prefs.copyTrimsGutter} toggle={() => update({ copyTrimsGutter: !prefs.copyTrimsGutter })} />
    <Switch title="Let terminal apps copy to the clipboard" description="Programs in the terminal can set the clipboard (OSC 52)."
      active={prefs.osc52} toggle={() => update({ osc52: !prefs.osc52 })} />
    <Switch title="Scroll to bottom on input" description="Typing while scrolled up jumps to the latest output."
      active={prefs.scrollOnUserInput} toggle={() => update({ scrollOnUserInput: !prefs.scrollOnUserInput })} />
    <SettingsRow label="Plain click on a link" description="Cmd/Ctrl-click always opens it." labelId="fm-terminal-link-click">
      <EffortSegments labelledBy="fm-terminal-link-click" efforts={linkClicks} current={prefs.linkClickBehavior}
        onChoose={value => update({ linkClickBehavior: value as TerminalPreferences['linkClickBehavior'] })} />
    </SettingsRow>
    <SettingsRow label="Middle click on a URL" labelId="fm-terminal-middle-click">
      <EffortSegments labelledBy="fm-terminal-middle-click" efforts={linkClicks} current={prefs.urlMiddleClickBehavior}
        onChoose={value => update({ urlMiddleClickBehavior: value as TerminalPreferences['urlMiddleClickBehavior'] })} />
    </SettingsRow>
    <Contrast value={prefs.minimumContrast} update={update} />
    <details className="fm-terminal-more"><DisclosureSummary><SettingsFoldLabel label="Scrolling and keys"
      description={platform === 'darwin' ? 'Scroll speed, scrollback, the terminal limit, word separators and the Option key.' : 'Scroll speed, scrollback, the terminal limit and word separators.'} /></DisclosureSummary>
      <ScrollSpeed prefs={prefs} update={update} />
      <Scrollback value={prefs.scrollback} update={update} />
      <TerminalLimitRow />
      <WordSeparators value={prefs.wordSeparator} update={update} />
      {platform === 'darwin' && <SettingsRow label="Option as Alt" description="Which Option keys send Alt to the terminal." labelId="fm-terminal-option-alt">
        <EffortSegments labelledBy="fm-terminal-option-alt" efforts={optionAsAlt} current={prefs.optionAsAlt}
          onChoose={option => update({ optionAsAlt: option as TerminalPreferences['optionAsAlt'] })} />
      </SettingsRow>}
      {platform === 'darwin' && <Switch title="JIS Yen (¥) to Backslash (\\)" description="The JIS Yen key sends a backslash."
        active={prefs.jisYenToBackslash} toggle={() => update({ jisYenToBackslash: !prefs.jisYenToBackslash })} />}
    </details>
    <ManageSessions closeSettings={closeSettings} />
  </SettingsPage>;
  // Appearance: the terminal's look, as its own two sections (text, theme); Inline images is one of its rows.
  return <TerminalAppearanceSettings before={<>{embedded}{alert}</>} rows={<Switch title="Inline images"
    description="Show images that terminal programs print." active={prefs.inlineImages} toggle={() => update({ inlineImages: !prefs.inlineImages })} />} />;
}
