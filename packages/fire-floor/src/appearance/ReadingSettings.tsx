import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
import { autoSaveDelay, updateReadingPreferences, useReadingPreferences } from '@elmo/ui/reading-preferences';
import '@elmo/side-pane/settings-form.css';

function Toggle({ label, description, active, change, focus, humanOnly }: { label: string; description?: string; active: boolean; change: (value: boolean) => void; focus?: boolean; humanOnly?: boolean }) {
  const control = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      const details = control.current?.closest('details');
      if (details) details.open = true;
      control.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  return <SettingsRow label={label} description={description} humanOnly={humanOnly}>{({ helpId }) => <button type="button" className="fm-view-switch"
    ref={control} role="switch" aria-label={label} aria-describedby={helpId} aria-checked={active} onClick={() => change(!active)}><span aria-hidden /></button>}
  </SettingsRow>;
}

const diffViews = [{ value: 'inline', label: 'Inline' }, { value: 'side-by-side', label: 'Side-by-side' }];
const treeOptions = [{ value: 'shown', label: 'Shown' }, { value: 'hidden', label: 'Hidden' }];
const wrapOptions = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }];

function Choice({ label, description, value, options, change }: { label: string; description?: string; value: string;
  options: { value: string; label: string }[]; change: (value: string) => void }) {
  return <SettingsRow label={label} description={description}>{({ labelId }) =>
    <EffortSegments labelledBy={labelId} efforts={options} current={value} onChoose={change} />}</SettingsRow>;
}

export function GitIgnoredFilesSetting({ query }: { query?: string }) {
  const { gitIgnored } = useReadingPreferences();
  return <Toggle label="Show Git-ignored files" description="List files Git ignores in the file explorer." focus={query === "Show Git-Ignored Files"}
    active={gitIgnored} change={value => updateReadingPreferences({ gitIgnored: value })} humanOnly />;
}

export default function ReadingSettings({ navigation, section, query, area = 'all' }: { navigation?: ReactNode; section: 'Editor' | 'Input'; query?: string; area?: 'daily' | 'appearance' | 'all' }) {
  const settings = useReadingPreferences();
  const [delay, setDelay] = useState<string>();
  const commit = () => {
    if (delay?.trim() && Number.isFinite(Number(delay))) updateReadingPreferences({ autoSaveDelayMs: autoSaveDelay(Number(delay)) });
    setDelay(undefined);
  };
  return <SettingsPage title={section} navigation={navigation} titleId="fm-reading-heading" humanOnly card>
    {section === 'Input' ? <Toggle label="Middle-click paste from selection" description="A middle click pastes the text you selected last."
      focus={query === "Middle-click Paste from Selection"}
      active={settings.middleClickPaste ?? shortcutPlatform() !== 'win32'}
      change={middleClickPaste => updateReadingPreferences({ middleClickPaste })} /> : <>
      {area !== 'appearance' && <><Toggle label="Auto save" description="Save edits after a short pause."
        active={settings.autoSave} change={autoSave => updateReadingPreferences({ autoSave })} />
      {settings.autoSave && <SettingsRow label="Auto save delay" description="How long to wait after the last edit." htmlFor="fm-auto-save-delay">
        <span className="fm-settings-edit" data-unit="">
          <input id="fm-auto-save-delay" className="fm-settings-field" type="number" aria-label="Auto save delay" min={250} max={10_000} step={250}
            value={delay ?? settings.autoSaveDelayMs} onChange={event => setDelay(event.target.value)}
            onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
          <span className="fm-settings-field-unit">ms</span>
        </span></SettingsRow>}</>}
      {area !== 'daily' && <>
      <Choice label="Default diff view" value={settings.diffView} options={diffViews}
        change={value => updateReadingPreferences({ diffView: value === 'side-by-side' ? value : 'inline' })} />
      <Choice label="Show whitespace in diffs" value={settings.diffWhitespace ? 'on' : 'off'} options={wrapOptions}
        change={value => updateReadingPreferences({ diffWhitespace: value === 'on' })} />
      <Choice label="Collapse unchanged regions" value={settings.diffCollapseUnchanged ? 'on' : 'off'} options={wrapOptions}
        change={value => updateReadingPreferences({ diffCollapseUnchanged: value === 'on' })} />
      <Choice label="Wrap lines in diffs" value={settings.diffWrap ? 'on' : 'off'} options={wrapOptions}
        change={value => updateReadingPreferences({ diffWrap: value === 'on' })} />
      <Choice label="Diff file tree" value={settings.diffFileTree ? 'shown' : 'hidden'} options={treeOptions}
        change={value => updateReadingPreferences({ diffFileTree: value === 'shown' })} />
      </>}
      {area !== 'appearance' && <><Toggle label="Rich Markdown spellcheck" description="Underline misspelled words in the rich Markdown editor."
        active={settings.markdownSpellcheck} change={markdownSpellcheck => updateReadingPreferences({ markdownSpellcheck })} />
      <Toggle label="Markdown review notes" description="Show the review notes button on Markdown files."
        active={settings.markdownReviewNotes} change={markdownReviewNotes => updateReadingPreferences({ markdownReviewNotes })} /></>}
    </>}
  </SettingsPage>;
}
