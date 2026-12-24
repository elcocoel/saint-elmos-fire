import { SettingsButton, SettingsControls, SettingsNote, SettingsPicker, SettingsSwitchRow, SettingsText } from '@elmo/ui/settings/parts';
import { SettingsGroups, type Rows, type SettingRow } from '@elmo/ui/settings/described';
// Section and control labels from stablyai/orca @ ccd4592, MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useRef, useState } from 'react';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
import { loadTerminalPreferences, setTerminalPreferences, watchTerminalPreferences } from '@elmo/side-pane/terminal-preferences';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import {
  readTerminalAppearance, saveTerminalAppearance, terminalColorRows, terminalDisplaySlot, terminalHex, terminalNumberOptions,
  terminalSlot, useTerminalAppearance, type TerminalAppearance, type TerminalNumber, type ThemeSlot,
} from '@elmo/side-pane/terminal-appearance';
import { terminalThemeColors } from '@elmo/side-pane/terminal-palette';
import { terminalThemes } from '@elmo/side-pane/terminal-theme-catalog';
import { parseTerminalImport, terminalImportLimit, type TerminalImportFormat } from './terminal-theme-import';

type Change = (patch: Partial<TerminalAppearance>) => void;
type Confirmation = { label: string; trigger: HTMLElement; title: string; apply: () => void; destructive?: boolean; preview?: string };
const options = (...labels: string[]) => labels.map(label => ({ value: label.toLowerCase(), label }));
const slots = options('Dark', 'Light');
const ligatureOptions = options('Auto', 'On', 'Off');
const cursorOptions = options('Block', 'Underline', 'Bar');

/** A number of the look, with its name, unit and range from the terminal's own list. */
function numberRow(look: TerminalAppearance, change: Change, name: TerminalNumber, help?: string): SettingRow {
  const { label, ...range } = terminalNumberOptions[name];
  return { kind: 'number', name: label, help, ...range, value: look[name], set: value => { if (value !== null) change({ [name]: value }); } };
}
/** A colour as its hex text; empty is the theme's, and Clear goes back to it. */
function colorRow({ name, help, value, fallback, change }: { name: string; help?: string; value: string; fallback: string; change: (color: string) => void }): SettingRow {
  return { kind: 'control', name, help: help ?? (value ? undefined : 'From the theme.'), control: ({ helpId }) => <SettingsControls>
    <SettingsText label={name} describedBy={helpId} value={value || fallback} maxLength={7} parse={text => terminalHex(text) || undefined} save={change} />
    {value && <SettingsButton label={`Use theme color for ${name}`} onClick={() => change('')}>Clear</SettingsButton>}
  </SettingsControls> };
}

/** Orca's ClaudeCodeThemeSyncSetting, with Orca's words: Claude Code on this machine wears the terminal's colours
 *  (@elmo/side-pane/claude-theme-sync; the engine writes Claude Code's files). */
export function ClaudeCodeThemeSyncRow() {
  const platform = shortcutPlatform();
  const [prefs, setPrefs] = useState(() => loadTerminalPreferences(platform));
  useEffect(() => watchTerminalPreferences(platform, setPrefs), [platform]);
  return <SettingsSwitchRow label="Match Claude Code to terminal theme"
    description="Claude Code on this computer uses your terminal colors and follows theme changes live, including outside Fire. Turning this off restores your previous Claude Code theme. Picking a theme in Claude Code stops the sync."
    checked={prefs.claudeCodeThemeSync}
    onToggle={() => setPrefs(setTerminalPreferences({ claudeCodeThemeSync: !prefs.claudeCodeThemeSync }, platform))} />;
}

/** The terminal's look on Appearance: its text, then its theme, each one card; the rarer settings fold away last.
 *  `rows` are the caller's own rows for the first card (Inline images); `before` sits above them. */
export default function TerminalAppearanceSettings({ before = [], rows = [] }: { before?: Rows; rows?: Rows }) {
  const look = useTerminalAppearance();
  const change = saveTerminalAppearance;
  const [target, setTarget] = useState<ThemeSlot>(() => terminalDisplaySlot(document.documentElement));
  const [pending, setPending] = useState<Confirmation>();
  const [undo, setUndo] = useState<{ text: string; apply: () => void }>();
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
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

  const imports = (name: string, help: string, choices: [TerminalImportFormat, string][]): SettingRow => ({ kind: 'actions', name, help,
    actions: choices.map(([format, verb]) => ({ verb, trusted: true, run: event => importFile(format, event.currentTarget) })) });
  const number = (name: TerminalNumber, help?: string) => numberRow(look, change, name, help);
  const removeTheme = (theme: TerminalAppearance['imported'][number], trigger: HTMLElement) => setPending({
    label: 'Delete theme', trigger, title: theme.label, destructive: true, apply: () => {
      const current = readTerminalAppearance();
      const dark = current.darkTheme === theme.id;
      const light = current.lightTheme === theme.id;
      change({ imported: current.imported.filter(row => row.id !== theme.id),
        ...(dark && { darkTheme: '' }), ...(light && { lightTheme: '' }) });
      setUndo({ text: theme.label, apply: () => {
        const latest = readTerminalAppearance();
        if (latest.imported.length >= 80 || latest.imported.some(row => row.id === theme.id)) return;
        change({ imported: [...latest.imported, theme], ...(dark && !latest.darkTheme && { darkTheme: theme.id }),
          ...(light && !latest.lightTheme && { lightTheme: theme.id }) });
      } });
    },
  });
  const lower = label.toLowerCase();

  return <>
    <input hidden type="file" ref={importer} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void review(file);
    }} />
    <SettingsGroups groups={[
      { title: 'Terminal', userOnly: true, rows: [
        ...before,
        error && { kind: 'own', id: 'error', piece: <SettingsNote tone="error">{error}</SettingsNote> },
        { kind: 'text', name: 'Font family', help: 'The terminal’s font. Empty follows the theme.', value: look.fontFamily, max: 100, empty: 'Theme default',
          set: fontFamily => change({ fontFamily }) },
        number('fontSize'),
        ...rows,
        imports('Import settings', 'Font and colours from a Ghostty or Kitty config.', [['ghostty', 'Ghostty'], ['kitty', 'Kitty']]),
        { kind: 'fold', name: 'Advanced', help: 'Weight, spacing, cursor and panes.', open: advanced, onOpen: setAdvanced, rows: [
          number('fontWeight'), number('fontWeightBold'), number('lineHeight'),
          { kind: 'choice', name: 'Font ligatures', help: 'Join character pairs such as -> into one glyph.', options: ligatureOptions, value: look.ligatures,
            set: value => change({ ligatures: value as TerminalAppearance['ligatures'] }) },
          number('backgroundOpacity', '0 is clear, 1 is solid.'), number('paddingX'), number('paddingY'),
          { kind: 'switch', name: 'Hide pointer while typing', on: look.hidePointer, set: hidePointer => change({ hidePointer }) },
          { kind: 'choice', name: 'Cursor shape', options: cursorOptions, value: look.cursorShape,
            set: value => change({ cursorShape: value as TerminalAppearance['cursorShape'] }) },
          { kind: 'switch', name: 'Cursor blinking', on: look.cursorBlink, set: cursorBlink => change({ cursorBlink }) },
          number('cursorOpacity'), number('inactivePaneOpacity', 'Panes without focus fade to this.'),
          number('dividerThickness', 'The line between terminal panes.'),
        ] },
      ] },
      { title: 'Terminal theme', userOnly: true, rows: [
        { kind: 'choice', name: 'Editing', help: 'The theme the rows below change. The window’s mode picks the one shown.', options: slots, value: target,
          set: value => setTarget(value === 'light' ? 'light' : 'dark') },
        target === 'light' && { kind: 'switch', name: 'Match dark mode', help: 'Light mode uses the dark theme.',
          on: !look.separateLightTheme, set: value => change({ separateLightTheme: !value }) },
        { kind: 'control', name: `${label} theme`, control: <SettingsControls>
          <SettingsPicker label={`${label} theme`} searchLabel="Search themes" display={choices.find(theme => theme.id === selection)?.label ?? 'Theme'}
            options={choices.map(theme => ({ label: theme.label, checked: theme.id === selection, action: () => selectTheme(theme.id) }))} />
          {active && <SettingsButton onClick={event => removeTheme(active, event.currentTarget)}>Delete</SettingsButton>}
        </SettingsControls> },
        undo && { kind: 'action', id: 'undo', name: undo.text, help: 'Changed.', verb: 'Undo', run: () => { undo.apply(); setUndo(undefined); } },
        colorRow({ name: `${label} divider color`, help: 'The line between panes in this mode.', value: look[`${slot}Divider`],
          fallback: slot === 'light' ? '#d4d4d8' : '#3f3f46', change: color => change({ [`${slot}Divider`]: color }) }), // ui-gate-ok: Orca's own defaults for the terminal
        imports('Import a theme', 'Colours from a Warp theme or a YAML file.', [['warp', 'Warp'], ['yaml', 'YAML']]),
        { kind: 'fold', name: 'Color overrides', help: `Single colours over the ${lower} theme.`, rows: [
          ...terminalColorRows.map(([key, name]) => colorRow({ name, value: colorOverrides[key] ?? '',
            fallback: terminalHex(activeColors[key]) || (slot === 'light' ? '#111111' : '#ffffff'),
            change: color => change({ [`${slot}Colors`]: { ...colorOverrides, [key]: color } }) })),
          Object.keys(colorOverrides).length > 0 && { kind: 'action', name: `Reset ${lower} color overrides`, verb: 'Reset', run: event => setPending({
            label: 'Reset', title: `Reset ${lower} color overrides`, destructive: true, trigger: event.currentTarget,
            apply: () => change({ [`${slot}Colors`]: {} }) }) },
        ] },
      ] },
    ]} />
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, trigger: pending.trigger, title: pending.title,
      preview: pending.preview, cancelLabel: 'Cancel' }} onClose={() => setPending(undefined)}
      destructive={pending.destructive ?? false} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setPending(undefined);
        pending.apply();
      }} />}
  </>;
}
