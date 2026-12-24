import { chooseAppBox, useBoxNow } from '@elmo/composer-voice/native-box/app-box';
import { SettingsGroups } from '@elmo/ui/settings/described';

/** Fire for iPhone's and iPad's own message box, a test: only there, and only in an app that has one this page can work with. */
export default function MessageBoxSetting() {
  const { offered, chosen, pad } = useBoxNow();
  return <SettingsGroups groups={[offered && { title: 'Message box', rows: [
    { kind: 'switch', name: 'New message box', help: `The ${pad ? 'iPad' : 'iPhone'}’s own box and voice controls, as a test. Your draft stays.`,
      userOnly: true, on: chosen, set: chooseAppBox },
  ] }]} />;
}
