import { useEffect, useState } from 'react';
import { BellRinging } from '@phosphor-icons/react';
import { notificationPermission } from './useNotifications';

export function SetupNotificationPermission() {
  const [state, setState] = useState<string>();
  useEffect(() => { void notificationPermission().then(result => setState(result?.permission)).catch(() => {}); }, []);
  if (state !== 'notDetermined') return null;
  return <button type="button" className="fm-overlay-control fm-overlay-control--row" onClick={event => {
    if (!event.nativeEvent.isTrusted) return;
    setState(undefined);
    void notificationPermission(true).then(result => setState(result?.permission)).catch(() => {});
  }}><BellRinging aria-hidden />Allow system notifications</button>;
}
