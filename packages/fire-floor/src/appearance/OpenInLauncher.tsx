import { useEffect, useState } from 'react';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { loadOpenInApps, openInApp, type OpenInConfig, type OpenInRequest } from './open-in-api';

export default function OpenInLauncher({ request, close }: {
  request: OpenInRequest; close: () => void;
}) {
  const lifecycle = useChatLifecycle();
  const [config, setConfig] = useState<OpenInConfig>();
  useEffect(() => {
    const controller = new AbortController();
    void loadOpenInApps(controller.signal).then(setConfig).catch(() => {
      if (!controller.signal.aborted) setConfig({ apps: [], revision: '' });
    });
    return () => controller.abort();
  }, []);
  const apps = config?.apps.filter(app => app.enabled).map(app => ({
    key: app.id,
    label: app.label,
    action: () => void openInApp(app.id, config.revision, request).catch(error => lifecycle?.notify?.(error.message)),
  })) ?? [];
  return <PopupMenu key={config?.revision ?? 'loading'} anchor={request.anchor} point="bottom-end" label="Open In Apps"
    close={close} items={apps.length ? apps
      : [{ label: config ? (config.revision ? 'No apps enabled' : 'Open In Apps unavailable') : 'Loading…',
        disabled: true, action: () => {} }]} />;
}
