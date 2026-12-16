import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsFoldLabel, SettingsPage, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { SearchField } from '@elmo/ui/SearchField';
// Section and control labels from stablyai/orca @ ccd4592, MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
import { loadTerminalPreferences, setTerminalPreferences, watchTerminalPreferences } from '@elmo/side-pane/terminal-preferences';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import {
  readTerminalAppearance, saveTerminalAppearance, terminalColorRows, terminalDisplaySlot, terminalHex, terminalNumberOptions,
  terminalSlot, useTerminalAppearance, type TerminalAppearance, type TerminalNumber, type ThemeSlot,
} from '@elmo/side-pane/terminal-appearance';
import { terminalThemeColors } from '@elmo/side-pane/terminal-palette';
import { terminalThemes } from '@elmo/side-pane/terminal-theme-catalog';
import { parseTerminalImport, terminalImportLimit, type TerminalImportFormat } from './terminal-theme-import';
import './terminal-appearance.css';

type Change = (patch: Partial<TerminalAppearance>) => void;
type Confirmation = { label: string; trigger: HTMLElement; title: string; apply: () => void; destructive?: boolean; preview?: string };
const options = (...labels: string[]) => labels.map(label => ({ value: label.toLowerCase(), label }));
const slots = options('Dark', 'Light');
const ligatureOptions = options('Auto', 'On', 'Off');
const cursorOptions = options('Block', 'Underline', 'Bar');

function Toggle({ label, description, value, change }: { label: string; description?: string; value: boolean; change: (value: boolean) => void }) {
  return <SettingsSwitchRow label={label} description={description} checked={value} onToggle={() => change(!value)} />;
}
function Choice({ label, description, value, choices, change }: { label: string; description?: string; value: string;
  choices: { value: string; label: string }[]; change: (value: string) => void }) {
  return <SettingsRow label={label} description={description}>{({ labelId }) =>
    <EffortSegments labelledBy={labelId} current={value} efforts={choices} onChoose={change} />}</SettingsRow>;
}
function NumberRow({ name, description, value, change }: { name: TerminalNumber; description?: string; value: number; change: Change }) {
  const { min, max, step, label, unit } = terminalNumberOptions[name];
  const [draft, setDraft] = useState<string>();
  return <SettingsRow label={label} description={description}>{({ helpId }) => <span className="fm-settings-edit fm-terminal-look-number" data-unit="">
    <input type="number" aria-label={label} aria-describedby={helpId} value={draft ?? value} min={min} max={max} step={step}
      onChange={event => setDraft(event.currentTarget.value)} onBlur={event => {
        if (Number.isFinite(event.currentTarget.valueAsNumber)) change({ [name]: event.currentTarget.valueAsNumber });
        setDraft(undefined);
      }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    <span className="fm-settings-field-unit">{unit}</span>
  </span>}</SettingsRow>;
}
function ColorRow({ label, description, value, fallback, change }: { label: string; description?: string; value: string; fallback: string; change: (color: string) => void }) {
  return <SettingsRow label={label} description={description ?? (value ? undefined : 'From the theme.')}><div className="fm-terminal-look-color">
    <input className="fm-setting-field" aria-label={label} size={8} key={value || fallback} defaultValue={value || fallback} maxLength={7}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={event => { const hex = terminalHex(event.currentTarget.value); if (hex) change(hex); else event.currentTarget.value = value || fallback; }} />
    {value && <button type="button" className="fm-overlay-control" aria-label={`Use theme color for ${label}`} onClick={() => change('')}>Clear</button>}
  </div></SettingsRow>;
}

/** The terminal's look on Appearance: its text, then its theme, each one card; the rarer settings fold away last.
 *  `rows` are the caller's own rows for the first card (Inline images); `before` sits above them. */
/** Orca's ClaudeCodeThemeSyncSetting, with Orca's words: Claude Code on this machine wears the terminal's colours
 *  (@elmo/side-pane/claude-theme-sync; the engine writes Claude Code's files). */
function ClaudeCodeThemeSyncRow() {
  const platform = shortcutPlatform();
  const [prefs, setPrefs] = useState(() => loadTerminalPreferences(platform));
  useEffect(() => watchTerminalPreferences(platform, setPrefs), [platform]);
  return <SettingsSwitchRow label="Match Claude Code to terminal theme"
    description="Claude Code on this computer uses your terminal colors and follows theme changes live, including outside Fire. Turning this off restores your previous Claude Code theme. Picking a theme in Claude Code stops the sync."
    checked={prefs.claudeCodeThemeSync}
    onToggle={() => setPrefs(setTerminalPreferences({ claudeCodeThemeSync: !prefs.claudeCodeThemeSync }, platform))} />;
}

export default function TerminalAppearanceSettings({ before, rows }: { before?: ReactNode; rows?: ReactNode }) {
  const look = useTerminalAppearance();
  const change = saveTerminalAppearance;
  const [target, setTarget] = useState<ThemeSlot>(() => terminalDisplaySlot(document.documentElement));
  const [pending, setPending] = useState<Confirmation>();
  const [undo, setUndo] = useState<{ text: string; apply: () => void }>();
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [query, setQuery] = useState('');
  const importer = useRef<HTMLInputElement>(null);
  const importChoice = useRef<{ format: TerminalImportFormat; trigger: HTMLButtonElement }>();
  const slot = terminalSlot(look, target);
  const selection = look[`${slot}Theme`];
  const activeColors = terminalThemeColors(look, target);
  const label = slot === 'light' ? 'Light' : 'Dark';
  const colorOverrides = look[`${slot}Colors`];
  const choices = [{ id: '', label: 'Fire' }, ...Object.keys(terminalThemes).map(id => ({ id, label: id })), ...look.imported];
  const title = choices.find(theme => theme.id === selection)?.label ?? 'Fire';
  const active = look.imported.find(theme => theme.id === selection);

  function selectTheme(theme: string) {
    if (theme === selection) return;
    change({ [`${slot}Theme`]: theme });
    setUndo({ text: title, apply: () => {
      if (readTerminalAppearance()[`${slot}Theme`] === theme) change({ [`${slot}Theme`]: selection });
    } });
    setBrowse(false);
    setQuery('');
  }

  function importFile(format: TerminalImportFormat, trigger: HTMLButtonElement) {
    importChoice.current = { format, trigger };
    importer.current?.click();
  }

  async function review(file: File) {
    const input = importChoice.current;
    if (!input) return;
    setError('');
    try {
      if (file.size > terminalImportLimit) throw new Error('File exceeds 128 KB.');
      const draft = parseTerminalImport(await file.text(), file.name, input.format);
      const changes = Object.keys(draft.settings).length;
      const colors = Object.keys(draft.colors).length;
      setPending({ label: 'Import', title: draft.label, trigger: input.trigger, preview: `${colors} colors · ${changes} settings`, apply: () => {
        const current = readTerminalAppearance().imported;
        if (colors && current.length >= 80) { setError('Remove an imported theme first.'); return; }
        const theme = colors && { id: 'imported:' + crypto.randomUUID(), label: draft.label, colors: draft.colors };
        change({ ...draft.settings, ...(theme && { imported: [...current, theme], [`${slot}Theme`]: theme.id }) });
      } });
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not read theme.'); }
  }

  const imports = (choices: [TerminalImportFormat, string][]) => <div className="fm-terminal-look-buttons">
    {choices.map(([format, text]) => <button type="button" className="fm-overlay-control" key={format}
      onClick={event => { if (event.nativeEvent.isTrusted) importFile(format, event.currentTarget); }}>{text}</button>)}
  </div>;

  return <>
    <input hidden type="file" ref={importer} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void review(file);
    }} />
    <SettingsPage title="Terminal" titleId="fm-terminal-settings" humanOnly card>
      {before}
      {error && <p role="alert">{error}</p>}
      <SettingsRow label="Font family" description="The terminal’s font. Empty follows the theme." htmlFor="fm-terminal-font">
        <input id="fm-terminal-font" className="fm-setting-field" type="text" aria-label="Font family" key={look.fontFamily}
          defaultValue={look.fontFamily} maxLength={100} placeholder="Theme default"
          onBlur={event => change({ fontFamily: event.currentTarget.value.trim() })}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      </SettingsRow>
      <NumberRow name="fontSize" value={look.fontSize} change={change} />
      {rows}
      <SettingsRow label="Import settings" description="Font and colours from a Ghostty or Kitty config.">
        {imports([['ghostty', 'Ghostty'], ['kitty', 'Kitty']])}
      </SettingsRow>
      <details className="fm-terminal-look-advanced" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
        <DisclosureSummary><SettingsFoldLabel label="Advanced" description="Weight, spacing, cursor and panes." /></DisclosureSummary>
        <NumberRow name="fontWeight" value={look.fontWeight} change={change} />
        <NumberRow name="fontWeightBold" value={look.fontWeightBold} change={change} />
        <NumberRow name="lineHeight" value={look.lineHeight} change={change} />
        <Choice label="Font ligatures" description="Join character pairs such as -> into one glyph." choices={ligatureOptions} value={look.ligatures}
          change={value => change({ ligatures: value as TerminalAppearance['ligatures'] })} />
        <NumberRow name="backgroundOpacity" description="0 is clear, 1 is solid." value={look.backgroundOpacity} change={change} />
        <NumberRow name="paddingX" value={look.paddingX} change={change} />
        <NumberRow name="paddingY" value={look.paddingY} change={change} />
        <Toggle label="Hide pointer while typing" value={look.hidePointer} change={hidePointer => change({ hidePointer })} />
        <Choice label="Cursor shape" choices={cursorOptions} value={look.cursorShape}
          change={value => change({ cursorShape: value as TerminalAppearance['cursorShape'] })} />
        <Toggle label="Cursor blinking" value={look.cursorBlink} change={cursorBlink => change({ cursorBlink })} />
        <NumberRow name="cursorOpacity" value={look.cursorOpacity} change={change} />
        <NumberRow name="inactivePaneOpacity" description="Panes without focus fade to this." value={look.inactivePaneOpacity} change={change} />
        <NumberRow name="dividerThickness" description="The line between terminal panes." value={look.dividerThickness} change={change} />
      </details>
    </SettingsPage>
    <SettingsPage title="Terminal theme" humanOnly card>
      <Choice label="Editing" description="The theme the rows below change. The window’s mode picks the one shown." choices={slots} value={target}
        change={value => setTarget(value === 'light' ? 'light' : 'dark')} />
      {target === 'light' && <Toggle label="Match dark mode" description="Light mode uses the dark theme."
        value={!look.separateLightTheme} change={value => change({ separateLightTheme: !value })} />}
      <SettingsRow label={`${label} theme`}><div className="fm-terminal-look-buttons">
        <SettingsPicker label={`${label} theme`} display={choices.find(theme => theme.id === selection)?.label ?? 'Theme'}
          options={choices.map(theme => ({ label: theme.label, checked: theme.id === selection, action: () => selectTheme(theme.id) }))} />
        <button type="button" className="fm-overlay-control" aria-expanded={browse} onClick={() => setBrowse(value => !value)}>Browse</button>
        {active && <button type="button" className="fm-overlay-control" onClick={event => setPending({
          label: 'Delete theme', trigger: event.currentTarget, title: active.label, destructive: true,
          apply: () => {
            const current = readTerminalAppearance();
            const dark = current.darkTheme === active.id;
            const light = current.lightTheme === active.id;
            change({ imported: current.imported.filter(theme => theme.id !== active.id),
              ...(dark && { darkTheme: '' }), ...(light && { lightTheme: '' }) });
            setUndo({ text: active.label, apply: () => {
              const latest = readTerminalAppearance();
              if (latest.imported.length >= 80 || latest.imported.some(theme => theme.id === active.id)) return;
              change({ imported: [...latest.imported, active], ...(dark && !latest.darkTheme && { darkTheme: active.id }),
                ...(light && !latest.lightTheme && { lightTheme: active.id }) });
            } });
          },
        })}>Delete</button>}
      </div></SettingsRow>
      {browse && <div className="fm-theme-browser">
        <SearchField label="Search themes" value={query} change={setQuery} />
        {choices.filter(theme => theme.label.toLowerCase().includes(query.toLowerCase())).map(theme =>
          <button type="button" key={theme.id} className="fm-overlay-control" onClick={() => selectTheme(theme.id)}>{theme.label}</button>)}
      </div>}
      <ClaudeCodeThemeSyncRow />
      {undo && <SettingsRow label={undo.text} description="Changed."><button type="button" className="fm-overlay-control" onClick={() => { undo.apply(); setUndo(undefined); }}>Undo</button></SettingsRow>}
      <ColorRow label={`${label} divider color`} description="The line between panes in this mode." value={look[`${slot}Divider`]}
        fallback={slot === 'light' ? '#d4d4d8' : '#3f3f46'} change={color => change({ [`${slot}Divider`]: color })} />
      <SettingsRow label="Import a theme" description="Colours from a Warp theme or a YAML file.">
        {imports([['warp', 'Warp'], ['yaml', 'YAML']])}
      </SettingsRow>
      <details className="fm-terminal-look-advanced"><DisclosureSummary><SettingsFoldLabel label="Color overrides"
        description={`Single colours over the ${label.toLowerCase()} theme.`} /></DisclosureSummary>
        {terminalColorRows.map(([key, name]) => <ColorRow key={key} label={name} value={colorOverrides[key] ?? ''}
          fallback={terminalHex(activeColors[key]) || (slot === 'light' ? '#111111' : '#ffffff')}
          change={color => change({ [`${slot}Colors`]: { ...colorOverrides, [key]: color } })} />)}
        {Object.keys(colorOverrides).length > 0 && <SettingsRow label={`Reset ${label.toLowerCase()} color overrides`}>
          <button type="button" className="fm-overlay-control" onClick={event => setPending({
            label: 'Reset', title: `Reset ${label.toLowerCase()} color overrides`, destructive: true,
            trigger: event.currentTarget, apply: () => change({ [`${slot}Colors`]: {} }),
          })}>Reset</button>
        </SettingsRow>}
      </details>
    </SettingsPage>
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, trigger: pending.trigger, title: pending.title,
      preview: pending.preview, cancelLabel: 'Cancel' }} onClose={() => setPending(undefined)}
      destructive={pending.destructive ?? false} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        pending.apply();
      }} />}
  </>;
}
