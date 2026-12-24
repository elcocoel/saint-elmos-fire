import type { ReactNode } from 'react';
import { SettingsGroups, SettingsRows, type SettingRow } from '@elmo/ui/settings/described';
import { shortcutPlatform } from '@elmo/ui/shortcuts';
import { autoSaveDelay, updateReadingPreferences, useReadingPreferences } from '@elmo/ui/reading-preferences';

const diffViews = [{ value: 'inline', label: 'Inline' }, { value: 'side-by-side', label: 'Side-by-side' }];
const treeOptions = [{ value: 'shown', label: 'Shown' }, { value: 'hidden', label: 'Hidden' }];
const onOff = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }];

export function GitIgnoredFilesSetting({ query }: { query?: string }) {
  const { gitIgnored } = useReadingPreferences();
  return <SettingsRows rows={[{ kind: 'switch', name: 'Show Git-ignored files', help: 'List files Git ignores in the file explorer.', userOnly: true,
    focus: query === 'Show Git-Ignored Files', on: gitIgnored, set: on => updateReadingPreferences({ gitIgnored: on }) }]} />;
}

export default function ReadingSettings({ section, query, area = 'all' }: {
  navigation?: ReactNode; section: 'Editor' | 'Input'; query?: string; area?: 'daily' | 'appearance' | 'all';
}) {
  const settings = useReadingPreferences();
  const change = updateReadingPreferences;
  const diffs = (name: string, on: boolean, set: (on: boolean) => void): SettingRow =>
    ({ kind: 'choice', name, value: on ? 'on' : 'off', options: onOff, set: value => set(value === 'on') });
  const input: SettingRow[] = [{ kind: 'switch', name: 'Middle-click paste from selection', help: 'A middle click pastes the text you selected last.',
    focus: query === 'Middle-click Paste from Selection', on: settings.middleClickPaste ?? shortcutPlatform() !== 'win32',
    set: middleClickPaste => change({ middleClickPaste }) }];
  const daily = area !== 'appearance', look = area !== 'daily';
  const editor: (SettingRow | false)[] = [
    daily && { kind: 'switch', name: 'Auto save', help: 'Save edits after a short pause.', on: settings.autoSave, set: autoSave => change({ autoSave }) },
    daily && settings.autoSave && { kind: 'number', name: 'Auto save delay', help: 'How long to wait after the last edit.', value: settings.autoSaveDelayMs,
      min: 250, max: 10_000, step: 250, unit: 'ms', set: delay => { if (delay !== null) change({ autoSaveDelayMs: autoSaveDelay(delay) }); } },
    look && { kind: 'choice', name: 'Default diff view', value: settings.diffView, options: diffViews,
      set: value => change({ diffView: value === 'side-by-side' ? value : 'inline' }) },
    look && diffs('Show whitespace in diffs', settings.diffWhitespace, diffWhitespace => change({ diffWhitespace })),
    look && diffs('Collapse unchanged regions', settings.diffCollapseUnchanged, diffCollapseUnchanged => change({ diffCollapseUnchanged })),
    look && diffs('Wrap lines in diffs', settings.diffWrap, diffWrap => change({ diffWrap })),
    look && { kind: 'choice', name: 'Diff file tree', value: settings.diffFileTree ? 'shown' : 'hidden', options: treeOptions,
      set: value => change({ diffFileTree: value === 'shown' }) },
    daily && { kind: 'switch', name: 'Rich Markdown spellcheck', help: 'Underline misspelled words in the rich Markdown editor.',
      on: settings.markdownSpellcheck, set: markdownSpellcheck => change({ markdownSpellcheck }) },
    daily && { kind: 'switch', name: 'Markdown review notes', help: 'Show the review notes button on Markdown files.',
      on: settings.markdownReviewNotes, set: markdownReviewNotes => change({ markdownReviewNotes }) },
  ];
  return <SettingsGroups groups={[{ title: section, userOnly: true, rows: section === 'Input' ? input : editor }]} />;
}
