import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playTone, playAudio } from './audio';
import { addressNotice, noticeLocation, type NotificationLocations } from './locations';
import type { OrcaTree, TreeChat, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { TERMINAL_BELL_EVENT, type TerminalBell } from '@elmo/side-pane/terminal-attention';
import { acceptsNotice, deliveries, lines, noticeBody, notificationsEnabled, type Notice, type NotificationSettings } from './rules';

type NativeResult = {
  delivered?: boolean;
  /** False where the system shows a notification without a sound (Linux): then the page plays it. */
  sound?: boolean;
  permission?: string;
  focused?: boolean;
};
type NativeCall = { type: string; [key: string]: unknown };
const RECONNECT_MS = [500, 1_000, 2_000, 5_000];
/** A bell rung again within this long is the same ring (a terminal's own, or Orca's for the same workspace). */
const BELL_MS = 3_000;

async function native(message: NativeCall): Promise<NativeResult | undefined> {
  const host = window.fireShell;
  if (!host?.capabilities.includes(message.type)) return undefined;
  return await host.send(message) as NativeResult;
}

export const notificationPermission = (request = false) => native({ type: 'notify.permission', request });
export const canRequestNotifications = () => notificationsEnabled
  && window.fireShell?.capabilities.includes('notify.permission') === true;

async function send(path: string, body?: BodyInit, type = 'application/json') {
  const response = await fetch(`/api/notifications${path}`, {
    method: 'POST', headers: { 'Content-Type': type }, body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Not saved');
  return data;
}

type Context = {
  home: string; onScreen: readonly string[]; settingsOpen: boolean;
  locations: NotificationLocations;
  workspaces: ReadonlySet<string>;
  voiceMuted: boolean;
  /** A door scoped to its own folder: false for a notice about a chat or workspace outside it (it is dropped here). */
  admits?: (notice: Notice) => boolean;
};

export function useNotifications(context: Context) {
  const [settings, setSettings] = useState<NotificationSettings>();
  const [loadError, setLoadError] = useState(false);
  const [toast, setToast] = useState<{ text: string; id: string }>();
  const [recent, setRecent] = useState<readonly Notice[]>([]);
  const [unread, setUnread] = useState<ReadonlyMap<string, Notice>>(new Map());
  const prefs = useRef(settings);
  const latest = useRef(context);
  const seen = useRef(new Set<string>());
  const timer = useRef<number>();
  const address = useCallback((notice: Notice) => addressNotice(notice, context.locations), [context.locations]);
  const windowFocused = useRef<boolean>();
  /** When each workspace's terminal bell last rang here, so Orca's notice and the terminal's own ring once. */
  const bells = useRef(new Map<string, number>());
  latest.current = context;

  const takeSettings = useCallback((value: NotificationSettings) => {
    prefs.current = value;
    setSettings(value);

    setLoadError(false);
  }, []);

  const deliver = useCallback(async (notice: Notice) => {
    const settings = prefs.current;
    if (!settings || seen.current.has(notice.id)) return;
    if (latest.current.admits?.(notice) === false) return;
    if (notice.kind === 'terminalBell') {
      const key = `${notice.home}\u0000${notice.workspace ?? ''}`;
      const last = bells.current.get(key);
      if (last !== undefined && Math.abs(notice.at - last) < BELL_MS) return; // the same ring, from the other side
      bells.current.set(key, notice.at);
    }
    seen.current.add(notice.id);
    if (seen.current.size > 256) seen.current.delete(seen.current.values().next().value!);
    const { onScreen, home, settingsOpen, locations, workspaces } = latest.current;
    const location = noticeLocation(locations, notice);
    const presence = {
      focused: document.visibilityState === 'visible' && (windowFocused.current ?? document.hasFocus()),
      inView: !settingsOpen && notice.home === home && (
        !!notice.chat && onScreen.includes(notice.chat) || !notice.chat && !!notice.workspace && workspaces.has(notice.workspace)),
    };
    const addressed = addressNotice(notice, locations);
    const channels = deliveries(settings, addressed, presence);
    if (notice.kind !== 'test') setRecent(before => [notice, ...before].slice(0, 128));
    // Terminal attention (a highlight until the user interacts) is retired, as Orca 1.4.309 retired it
    // (main/persistence/applying-settings/terminal-attention-deprecation-notice.ts): tab and notification alerts stay.
    if (channels.marks && notice.chat) {
      const chat = notice.chat;
      setUnread(previous => {
        const next = new Map(previous);
        next.delete(chat);
        next.set(chat, notice);
        if (next.size > 256) next.delete(next.keys().next().value!);
        return next;
      });
    }
    const speak = channels.voice && !latest.current.voiceMuted;
    if (!channels.system && !channels.sound && !speak) return { active: false, delivered: false };
    const message = notice.message ?? lines[notice.kind];
    const body = noticeBody(notice, location?.title);
    setToast({ text: message, id: notice.id });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(undefined), 4800);
    // The packaged shell requests notification permission through Setup. An older shell used to ask in notify.
    const systemSound = channels.sound && settings.preset === 'system' && settings.volume === 100;
    const system = channels.system && canRequestNotifications()
      ? native({ type: 'notify', title: message, body, id: notice.id, sound: systemSound }).catch(() => undefined)
      : undefined;
    const sound = async () => {
      if (!channels.sound) return;
      const shown = systemSound ? await system : undefined;
      if (shown?.delivered && shown.sound !== false) return;
      try {
        if (settings.preset === 'custom') await playAudio('/api/notifications/sound', settings.volume);
        else if (settings.preset === 'system' && window.fireShell?.capabilities.includes('notify.sound')) {
          await native({ type: 'notify.sound', volume: settings.volume });
        } else playTone(settings.preset, settings.volume);
      } catch { /* Sound hardware may be unavailable. Other channels still work. */ }
    };
    const voice = speak ? playAudio(`/api/notifications/voice/${notice.kind}${
      notice.kind === 'alert' ? `?id=${encodeURIComponent(notice.id)}` : ''}`) : false;
    const [result, spoken] = await Promise.all([system, voice, sound()]);
    return { active: true, delivered: result?.delivered === true, voice: spoken };
  }, []);

  useEffect(() => {
    if (!notificationsEnabled) return;
    // A WebSocket, not another event stream: each Fire page already holds two of the browser's six connections per
    // host (its lease and chat streams), so a third left two Fire windows with none for anything else.
    let loaded = false;
    let closed = false;
    let attempt = 0;
    let after = '';
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    const open = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const query = after ? `?after=${encodeURIComponent(after)}` : '';
      const next = new WebSocket(`${scheme}//${window.location.host}/api/notifications/socket${query}`);
      socket = next;
      next.onopen = () => { attempt = 0; };
      next.onmessage = event => {
        const frame = JSON.parse(String(event.data)) as
          { type: 'settings'; settings: NotificationSettings } | { type: 'notice'; cursor: string; notice: Notice };
        if (frame.type === 'settings') {
          takeSettings(frame.settings);
          loaded = true;
        } else {
          after = frame.cursor;
          void deliver(frame.notice);
        }
      };
      next.onclose = () => {
        if (closed || socket !== next) return;
        if (!loaded) setLoadError(true);
        retry = window.setTimeout(open, RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]);
        attempt += 1;
      };
    };
    open();
    const state = (event: Event) => {
      windowFocused.current = (event as CustomEvent<NativeResult>).detail?.focused;
    };
    window.addEventListener('fire:window.state', state);
    let mounted = true;
    void native({ type: 'window.state' }).then(result => {
      if (mounted && windowFocused.current === undefined) windowFocused.current = result?.focused;
    }).catch(() => {});
    return () => {
      mounted = false;
      window.removeEventListener('fire:window.state', state);
      closed = true;
      window.clearTimeout(retry);
      socket?.close();
      window.clearTimeout(timer.current);
    };
  }, [deliver, takeSettings]);

  // A terminal shown in this window rings its bell here (TerminalEmulator): Orca rings only the terminals its own window
  // draws, so Fire's would stay silent.
  useEffect(() => {
    if (!notificationsEnabled) return;
    const ring = (event: Event) => {
      const bell = (event as CustomEvent<TerminalBell>).detail;
      if (!bell?.home) return;
      const at = Date.now();
      void deliver({ id: `bell:${bell.home}:${bell.handle}:${at}`, home: bell.home, kind: 'terminalBell', at, hidden: false,
        ...(bell.workspace ? { workspace: bell.workspace } : {}), title: bell.title });
    };
    window.addEventListener(TERMINAL_BELL_EVENT, ring);
    return () => window.removeEventListener(TERMINAL_BELL_EVENT, ring);
  }, [deliver]);

  const update = useCallback(async (patch: Partial<NotificationSettings>) => {
    takeSettings(await send('', JSON.stringify(patch)));
  }, [takeSettings]);
  const upload = useCallback(async (file: File) => {
    takeSettings(await send(`/sound?confirmed=true&name=${encodeURIComponent(file.name)}`, file, file.type));
  }, [takeSettings]);
  const test = useCallback(async () => deliver(await send('/test', JSON.stringify({ confirmed: true }))), [deliver]);

  useEffect(() => {
    if (!notificationsEnabled) return;
    const markSeen = () => {
      if (context.settingsOpen || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      setUnread(previous => {
        if (!context.onScreen.some(id => previous.has(id))) return previous;
        const next = new Map(previous);
        context.onScreen.forEach(id => next.delete(id));
        return next;
      });
    };
    markSeen();
    window.addEventListener('focus', markSeen);
    document.addEventListener('visibilitychange', markSeen);
    return () => {
      window.removeEventListener('focus', markSeen);
      document.removeEventListener('visibilitychange', markSeen);
    };
  }, [context.onScreen, context.settingsOpen, unread]);

  return useMemo(() => ({ settings, loadError, toast, unread, recent, update, upload, test, address }), [
    settings, loadError, toast, unread, recent, update, upload, test, address,
  ]);
}

export type Notifications = ReturnType<typeof useNotifications>;

export function notificationTree(tree: OrcaTree | null, home: string | null, notifications: Notifications): OrcaTree | null {
  const settings = notifications.settings;
  if (!settings || !tree) return tree;
  const projectChat = (chat: TreeChat, host: string | undefined) => {
    const notice = notifications.unread.get(chat.sessionId);
    const current: Notice | undefined = notice ?? (chat.attention && home ? {
      id: chat.attention.id, home, kind: chat.attention.kind === 'prompt' ? 'needsInput'
        : chat.attention.outcome === 'failure' ? 'error' : 'finished',
      chat: chat.sessionId, host, hidden: false, at: chat.attention.at,
    } : undefined);
    if (!current) return chat;
    const show = deliveries(settings, notifications.address(current),
      { focused: false, inView: false }).marks;
    if (!show) return chat.attention ? { ...chat, attention: undefined } : chat;
    if (!notice || chat.attention) return chat;
    return { ...chat, attention: {
      id: notice.id, kind: notice.kind === 'needsInput' ? 'prompt' as const : 'turnCompleted' as const,
      outcome: notice.kind === 'error' ? 'failure' as const : undefined, at: notice.at,
    } };
  };
  const projectWorkspace = (workspace: TreeWorkspace): TreeWorkspace => {
    const chats = workspace.chats.map(chat => projectChat(chat, workspace.machine));
    const hidden = workspace.hidden?.map(chat => projectChat(chat, workspace.machine));
    const children = workspace.children?.map(projectWorkspace);
    if (chats.every((row, i) => row === workspace.chats[i])
      && hidden?.every((row, i) => row === workspace.hidden?.[i]) !== false
      && children?.every((row, i) => row === workspace.children?.[i]) !== false) return workspace;
    return { ...workspace, chats, hidden, children };
  };
  const projects = tree.projects.map(project => {
    const workspaces = project.workspaces.map(projectWorkspace);
    return workspaces.every((row, i) => row === project.workspaces[i]) ? project : { ...project, workspaces };
  });
  return projects.every((row, i) => row === tree.projects[i]) ? tree : { ...tree, projects };
}
