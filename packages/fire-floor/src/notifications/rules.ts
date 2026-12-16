import { pendingQuestionNotificationBody } from '@elmo/orca-chat/generated/chat.js';

export type Kind = 'finished' | 'needsInput' | 'error' | 'terminalBell' | 'alert' | 'test';
export type Preset = 'system' | 'two-tone' | 'bong' | 'thump' | 'blip' | 'sonar' | 'blop' | 'ding' | 'clack' | 'beep' | 'custom';
export type Notice = {
  id: string; home: string; kind: Kind; at: number; hidden: boolean;
  chat?: string; workspace?: string; title?: string; host?: string;
  /** An Orca chat's needs-input: the question it waits on (its awaitsBlockingQuestion.text), when it has one. */
  question?: string;
  /** That chat's agent, with its question (Orca's body names it when the question is only markup). */
  agent?: string;
  /** An alert's own words (a door's programs, or what a door's module says): its headline in place of the kind's line. */
  message?: string; level?: 'info' | 'error';
};

export type NotificationSettings = {
  enabled: boolean; finished: boolean; needsInput: boolean; error: boolean; terminalBell: boolean; alert: boolean;
  system: boolean; sound: boolean; voice: boolean; marks: boolean; notifyHidden: boolean; terminalAttention?: boolean;
  suppressFocused: boolean; suppressInView: boolean; volume: number; preset: Preset;
  apps: Record<string, boolean>; hosts?: Record<string, boolean>; customSound?: { name: string };
  /** Alert kinds (`<door>.<what>`) sent away from this machine (engine/fire_engine/notify_away.py). */
  away?: Record<string, boolean>;
};

export const notificationsEnabled = import.meta.env?.VITE_FIRE_NOTIFICATIONS !== 'off'
  && typeof document !== 'undefined'
  && document.querySelector('meta[name="fire-notifications"][content="available"]') !== null;

export const defaults: NotificationSettings = {
  enabled: true, finished: true, needsInput: true, error: true, terminalBell: false, terminalAttention: false, alert: true,
  system: true, sound: true, voice: true, marks: true, notifyHidden: false,
  suppressFocused: true, suppressInView: true, preset: 'system', volume: 100, apps: {}, hosts: {}, away: {},
};

export type Presence = { focused: boolean; inView: boolean };
export type Delivery = { system: boolean; sound: boolean; voice: boolean; marks: boolean };

export function notificationMachine(host: string): string {
  const nested = /^nested:([^/]+)\/[^/]+$/.exec(host);
  return nested ? `runtime:${nested[1]}` : host;
}

export function acceptsNotice(settings: NotificationSettings, notice: Pick<Notice, 'home' | 'host' | 'hidden'>): boolean {
  const host = notice.host ?? 'local';
  return settings.enabled && settings.apps[notice.home] !== false
    && settings.hosts?.[host] !== false && settings.hosts?.[notificationMachine(host)] !== false
    && (settings.notifyHidden || !notice.hidden);
}

export function deliveries(settings: NotificationSettings, notice: Notice, presence: Presence): Delivery {
  const test = notice.kind === 'test';
  const allowed = test ? settings.enabled : acceptsNotice(settings, notice) && settings[notice.kind]
    && !(settings.suppressInView && presence.focused && presence.inView);
  const interrupt = allowed && (test || !settings.suppressFocused || !presence.focused);
  return {
    system: interrupt && settings.system,
    sound: interrupt && settings.sound && settings.volume > 0,
    voice: interrupt && settings.voice && notice.kind !== 'terminalBell',
    marks: allowed && !test && !!notice.chat && settings.marks,
  };
}

export const lines: Record<Kind, string> = {
  finished: 'An agent finished its task.',
  needsInput: 'An agent needs your input.',
  error: 'An agent ran into an error.',
  terminalBell: 'A background terminal rang its bell.',
  alert: 'An app needs your attention.',
  test: 'This is a test notification from Fire.',
};

/** A system notification's body: for an Orca chat waiting on a question, Orca's own body naming it
 *  (notification-options.ts); otherwise the chat's title, as before. */
export function noticeBody(notice: Notice, chatTitle: string | undefined): string | undefined {
  return (notice.kind === 'needsInput' && pendingQuestionNotificationBody(notice.question, notice.agent)) || chatTitle || notice.title;
}
