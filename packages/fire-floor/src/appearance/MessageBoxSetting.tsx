import { chooseAppBox, useBoxNow } from '@elmo/composer-voice/native-box/app-box';
import { SettingsGroups } from '@elmo/ui/settings/described';

const styles = [{ value: 'mobile', label: 'Mobile' }, { value: 'desktop', label: 'Desktop' }] as const;

/** Which message box an iPhone or iPad shows: the app's own (Mobile, the default) or the page's (Desktop). Only there, and
 *  only in an app that has one this page can work with. */
export default function MessageBoxSetting() {
  const { offered, chosen } = useBoxNow();
  return <SettingsGroups groups={[offered && { title: 'Message box', rows: [
    { kind: 'choice', name: 'Style', userOnly: true, value: chosen ? 'mobile' : 'desktop', options: styles,
      set: value => chooseAppBox(value === 'mobile') },
  ] }]} />;
}
