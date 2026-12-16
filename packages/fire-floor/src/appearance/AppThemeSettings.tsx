import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import { pickerThemes, ThemePicker } from '@elmo/ui/ThemePicker';
import { SettingsRow } from '@elmo/ui/SettingsPage';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { appearanceManifest } from './app-look';

/** The app's theme (the list setup has) and light or dark (Settings' one segmented control), as two rows of a card. */
export function AppThemeSettings() {
  const appearance = useAppearanceController(appearanceManifest);
  const mode = appearance.mode;
  return <>
    <SettingsRow label="Theme" description="The colours of the whole app." className="fr-row--stack fm-settings-themes" humanOnly>
      <ThemePicker themes={pickerThemes(appearanceManifest.themeCatalog)} current={appearance.themeId} mode={mode} onTheme={appearance.setTheme} />
    </SettingsRow>
    <SettingsRow label="Light or dark" description="System follows this machine." humanOnly>{({ labelId }) =>
      <EffortSegments labelledBy={labelId} current={mode} onChoose={appearance.setMode}
        efforts={appearanceManifest.appearanceProjection.modes.map(choice => ({ value: choice.id, label: choice.label }))} />}
    </SettingsRow>
  </>;
}
