export type Shell = {
  version: number;
  capabilities: readonly string[];
  send(message: { type: 'hud.readWindowBelow' }): Promise<{
    platform: string;
    frontmost?: {app: string; title: string} | null;
    window?: {app: string; title: string; id: number; bounds: {x: number; y: number; width: number; height: number}} | null;
    error?: string;
    note?: string;
  }>;
  send(message: { type: string; [key: string]: unknown }): Promise<{ visible: boolean }>;
};

declare global {
  interface Window { fireShell?: Shell }
}

export function shell() {
  return typeof window === 'undefined' ? undefined : window.fireShell;
}

export function hudMessage(type: string, fields: Record<string, unknown> = {}) {
  const host = shell();
  if (host?.capabilities.includes(type)) void host.send({ type, ...fields });
}
