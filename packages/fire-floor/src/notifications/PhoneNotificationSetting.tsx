import { SettingsGroups } from '@elmo/ui/settings/described';
import { usePhoneNotify } from './phone-link';

/** Notifications on this iPhone or iPad with Fire closed: its own switch. Which ones are worth it is set on the computer. */
export default function PhoneNotificationSetting() {
  const [state, turn] = usePhoneNotify();
  return <SettingsGroups groups={[state && { title: 'Notifications', userOnly: true, rows: [
    { kind: 'switch', name: 'System notifications', userOnly: true, on: state.on, help: state.refused && 'Allow it in Settings', set: turn },
  ] }]} />;
}
