import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import { AppearanceChoice } from '@elmo/ui/AppearanceChoice';
import { pickerThemes } from '@elmo/ui/ThemePicker';
import { SettingsRows } from '@elmo/ui/settings/described';
import { appearanceManifest } from './app-look';

/** Light or dark and the app's theme: Fire's one appearance choice, its three buttons in a row of the card. */
export function AppThemeSettings() {
  const { mode, setMode, themeId, setTheme } = useAppearanceController(appearanceManifest);
  return <div className="fm-app-look" data-surface-human-only="">
    <AppearanceChoice modes={appearanceManifest.appearanceProjection.modes} mode={mode} onMode={setMode}
      themes={pickerThemes(appearanceManifest.themeCatalog)} current={themeId} onTheme={setTheme}
      head={modes => <SettingsRows rows={[{ kind: 'control', name: 'Theme', control: modes }]} />} />
  </div>;
}
