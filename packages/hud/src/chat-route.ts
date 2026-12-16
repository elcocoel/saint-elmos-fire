import { listChats } from '@elmo/orca-client/companion-api';

export type HudTarget = { chat: string | null; profile: string | null };
export type HudProfileAdapter = {
  /** Bind a new renderer to the profile that owns the requested chat. */
  connect(profile: string): Promise<void>;
};

export function hudTarget(url: URL): HudTarget {
  let chat = null;
  if (url.hash.startsWith('#/')) {
    try { chat = decodeURIComponent(url.hash.slice(2)) || null; } catch { /* malformed route */ }
  }
  return {chat, profile: url.searchParams.get('profile')?.trim() || null};
}

export function hudTargetUrl(base: string, target: HudTarget): URL {
  const url = new URL('/hud', base);
  if (target.profile?.trim()) url.searchParams.set('profile', target.profile.trim());
  if (target.chat) url.hash = '/' + encodeURIComponent(target.chat);
  return url;
}

/** Fire's engine owns the focused lane. A multi-profile host must finish binding
 * its gateway before resolving a chat id, since ids are scoped to the profile. */
export async function chatAtOpen(url: URL, adapter?: HudProfileAdapter, focused = listChats): Promise<string | null> {
  const {chat, profile} = hudTarget(url);
  if (profile) {
    if (!adapter) throw new Error('This Fire engine has one local profile.');
    await adapter.connect(profile);
  }
  return chat ?? (await focused()).selected;
}
