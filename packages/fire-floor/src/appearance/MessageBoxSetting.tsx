import { chooseAppBox, useBoxNow } from '@elmo/composer-voice/native-box/app-box';
import { SettingsPage, SettingsSwitchRow } from '@elmo/ui/SettingsPage';

/** Fire for iPhone's and iPad's own message box, a test: only there, and only in an app that has one this page can work with. */
export default function MessageBoxSetting() {
  const { offered, chosen, pad } = useBoxNow();
  if (!offered) return null;
  return <SettingsPage title="Message box" card>
    <SettingsSwitchRow label="New message box" description={`The ${pad ? 'iPad' : 'iPhone'}’s own box and voice controls, as a test. Your draft stays.`}
      checked={chosen} humanOnly onToggle={() => chooseAppBox(!chosen)} />
  </SettingsPage>;
}
