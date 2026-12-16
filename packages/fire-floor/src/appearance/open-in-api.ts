import { createContext } from 'react';

export type OpenInApp = { id: string; label: string; command: string; enabled: boolean };
/** `presets`: this machine's own apps the engine offers beside the editors (the Mac's Finder and Terminal). */
export type OpenInConfig = { apps: OpenInApp[]; revision: string; presets?: Omit<OpenInApp, 'enabled'>[] };
export type OpenInTarget = { path: string; workspace?: string; label?: string };
export type OpenInRequest = OpenInTarget & { anchor: HTMLElement };
export const OpenInContext = createContext<((request: OpenInRequest) => void) | null>(null);
const path = '/api/settings/open-in';

async function send<T>(suffix: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path + suffix, options);
  const value = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof value?.detail === 'string' ? value.detail : 'Open In Apps is unavailable.');
  return value;
}

export function loadOpenInApps(signal?: AbortSignal) {
  return send<OpenInConfig>('', { signal });
}

export function saveOpenInApps(config: OpenInConfig) {
  return send<OpenInConfig>('', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config),
  });
}

export function openInApp(app: string, revision: string, target: OpenInTarget) {
  return send<{ ok: true }>('/launch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app, revision, path: target.path, workspace: target.workspace }),
  });
}
