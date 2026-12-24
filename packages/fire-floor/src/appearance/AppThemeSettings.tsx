import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import { pickerThemes, ThemePicker } from '@elmo/ui/ThemePicker';
import { SettingsRows } from '@elmo/ui/settings/described';
import { appearanceManifest } from './app-look';

/** The app's theme (the list setup has) and light or dark, as two rows of a card. */
export function AppThemeSettings() {
  const { mode, setMode, themeId, setTheme } = useAppearanceController(appearanceManifest);
  return <SettingsRows rows={[
    { kind: 'control', name: 'Theme', help: 'The colours of the whole app.', userOnly: true, stack: true,
      control: <ThemePicker themes={pickerThemes(appearanceManifest.themeCatalog)} current={themeId} mode={mode} onTheme={setTheme} /> },
    { kind: 'choice', name: 'Light or dark', help: 'System follows this machine.', userOnly: true, value: mode, set: setMode,
      options: appearanceManifest.appearanceProjection.modes.map(choice => ({ value: choice.id, label: choice.label })) },
  ]} />;
}
