// Every notice, menu, pop-over, window and card in Fire, numbered, each open in its real state, with the real
// components, Fire's tokens and themes. Not part of the app: a page to look at (tests/surfaces/serve.sh).
//
//   /tests/surfaces/            the numbered grid, a theme and mode switch; each surface in its own frame
//   /tests/surfaces/?item=N     one surface, open (the frame's page; an end-to-end pass opens and closes it here)
//
// The engine is not running: the page answers the components' few reads itself (fixtures below), so nothing here
// reaches this machine's Fire or its data.
import { StrictMode, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Brain, ShieldCheck, Waveform } from '@phosphor-icons/react';
import { bootFireWindow } from '@elmo/composer-voice/fire-window';
import { ChatFloorProviders } from '@elmo/composer-voice/ChatFloorProviders';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import type { SettingsManifest } from '@/settings/manifest';

import { FirstRun } from '@elmo/first-run/FirstRun';
import { openSetup } from '@elmo/first-run/setup-store';
import { RemoveBox } from '@elmo/first-run/frames';
import { DownloadsPill } from '@elmo/first-run/DownloadsList';
import { CompanionShell } from '@elmo/side-pane/CompanionShell';
import { ConnectCard, HomeMenu, HomeProgressCard } from '@elmo/side-pane/ConnectCard';
import { OrcaPanel } from '@elmo/side-pane/OrcaPanel';
import { UsageMeter } from '@elmo/side-pane/UsageMeter';
import { ModelsMeter } from '@elmo/side-pane/ModelsMeter';
import { OrcaMenu } from '@elmo/chat-lifecycle/OrcaMenu';
import { WorkspaceActions } from '@elmo/chat-lifecycle/PanelPieces';
import { ChatLifecycleProvider } from '@elmo/chat-lifecycle/ChatLifecycle';
import { LifecycleContext, useChatLifecycle, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { AgentSessionContinuationDialog } from '@elmo/chat-lifecycle/orca/components/agent-session-continuation/AgentSessionContinuationDialog';
import { ChatSettingsButton } from '@elmo/transcript/orca/components/native-chat/ChatSettingsButton';
import { ModelPanel, PermissionModeList } from '@elmo/transcript/orca/components/native-chat/ChatSettingsPicker';
import { ContextUsageCard } from '@elmo/transcript/orca/components/native-chat/ChatContextUsage';
import { chatContextUsage } from '@elmo/orca-chat/generated/chat.js';
import { OrcaApprovalCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaApprovalCard';
import { OrcaQueuedMessageList } from '@elmo/transcript/orca/components/native-chat/queue/OrcaQueuedMessageList';
import { NativeChatTextAttachmentPreview } from '@elmo/transcript/orca/components/native-chat/media/text/NativeChatTextAttachmentPreview';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { Popover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import { NoticeLine } from '@elmo/ui/NoticeLine';
import { useDismiss } from '@elmo/ui/dismiss';
import { PaneAttentionRow } from '@elmo/composer-voice/WatchedPaneState';
import { ConvertOfferCard } from '@elmo/composer-voice/ConvertOfferCard';
import { VoicePickerPanel } from '@elmo/composer-voice/ChatVoicePicker';
import { VoiceSettings } from '@/components/VoiceSettings';
import { VoiceEnrollmentDialog } from '@/components/settings/VoiceEnrollmentDialog';
import { FileTabMenu } from '@elmo/files/FileTabMenu';
import type { ChatSettingsOptions } from '@elmo/orca-client/chat-settings';
import type { Home } from '@elmo/orca-client/homes';
import type { ChatSpeech, SpeechVoice } from '@elmo/composer-voice/voice-per-chat';
import accounts from '../../../../engine/tests/fixtures/accounts-list.json';
import { fakeEngine, home } from './setup-fixture';

/** Setup's engine for its two pages: apps on this machine, one connected; nothing installed yet. */
const SETUP_ENGINE = fakeEngine({ homes: [home('claude-code', 'available', { action: 'connect' }), home('codex', 'connected'), home('orca', 'available', { builtIn: true } as never)] }, []);

const manifest = settingsManifest as unknown as SettingsManifest;
const GB = 1024 ** 3;

// ── fixtures: what the engine would answer ─────────────────────────────────────────────────────────────────────

const ORCA: Home = { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', builtIn: true } as Home;
const MYAPP: Home = {
  id: 'claude-code', name: 'Claude Code', agent: 'claude', state: 'connected',
  switchedOn: ['see', 'drive', 'answer', 'settings', 'start', 'usage', 'attachments'],
  notOffered: { git: 'Not mapped yet in this bridge.', crew: 'Claude Code has no crew.' },
  lastError: { text: 'No running turn.', at: '2026-11-25T09:00:00Z' },
} as unknown as Home;
const SETUP_MESSAGE = 'Connect yourself to Fire: read http://127.0.0.1:8848/connect/START.md and follow it.';

const MODELS_VIEW = {
  machine: { totalBytes: 64 * GB, usedBytes: 41 * GB, freePercent: 36, pressure: 'low' },
  policy: { idleMinutes: 10, choices: [0, 5, 10, 30, 60], scope: 'fire' },
  sources: [
    { id: 'fire', label: 'Fire', reachable: true, heldBytes: 6 * GB, models: 2 },
    { id: 'process', label: 'Elsewhere on this machine', reachable: true, heldBytes: null, models: 1 },
  ],
  models: [
    { id: 'fire:engine', source: 'fire', name: 'Fire engine', bytes: 1 * GB, detail: '', bytesKind: 'footprint', pid: 1, idleSeconds: 0, chosen: true, pinned: false, state: 'loaded', action: null, actionLabel: '', confirm: false, catalogGb: null, peakBytes: null },
    { id: 'fire:kokoro', source: 'fire', name: 'Kokoro', bytes: 0.4 * GB, detail: '', bytesKind: 'footprint', pid: 1, idleSeconds: 900, chosen: true, pinned: false, state: 'loaded', action: 'unload', actionLabel: 'Unload', confirm: false, catalogGb: 0.35, peakBytes: null },
    { id: 'process:700', source: 'process', name: 'bench', bytes: 3 * GB, detail: '', bytesKind: 'footprint', pid: 700, idleSeconds: 0, chosen: false, pinned: false, state: 'loaded', action: 'quit', actionLabel: 'Quit', confirm: true, catalogGb: null, peakBytes: null },
  ],
  unloaded: [],
  readAt: Date.now(),
};
const USAGE_KEYS = ['claude', 'codex', 'gemini', 'antigravity', 'opencodeGo', 'kimi', 'minimax', 'grok', 'cursor', 'zcode', 'muse'];
const usageState = (accounts as { result: { rateLimits: Record<string, unknown> } }).result.rateLimits;
const USAGE_VIEW = {
  rateLimits: Object.fromEntries(USAGE_KEYS.map((key) => [key, usageState[key] ?? null])),
  configured: { claudeManagedAccounts: 1, codexManagedAccounts: 0, cursorAuthConfigured: false },
  readAt: Date.now(),
};
const AGENT_MODELS = {
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: true,
      efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }], defaultEffort: 'high' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', isDefault: false, efforts: [] },
  ],
  defaultModel: 'claude-opus-5-5',
};

/** The few reads the components make, answered here; anything else is refused, as an engine would refuse it. */
function answer(url: string): unknown | undefined {
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (path.startsWith('/api/homes') && !path.includes('/', 11)) return { homes: [ORCA, MYAPP], setup: { message: SETUP_MESSAGE } };
  if (path.startsWith('/api/models')) return MODELS_VIEW;
  if (path.startsWith('/api/usage')) return { ok: true, ...USAGE_VIEW };
  if (path.startsWith('/api/workspaces/agents')) return { agents: ['claude', 'codex'], defaultAgent: 'claude' };
  if (path.startsWith('/api/workspaces/models')) return AGENT_MODELS;
  if (path.startsWith('/api/first-run')) return new Promise(() => {}); // setup's first moment: still finding
  if (path.startsWith('/api/voice-boxes/downloads')) return [];
  if (path.startsWith('/api/speech-pipelines')) return { pipelines: [
    { id: 'kokoro_parakeet_pvad', label: 'Kokoro + Parakeet', description: '', components: [] },
    { id: 'chatterbox_parakeet_pvad', label: 'Chatterbox + Parakeet', description: '', components: [] },
  ] };
  return undefined;
}
const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!/\/api\//.test(url)) return realFetch(input, init);
  const body = answer(url);
  if (body instanceof Promise) return body;
  return body === undefined
    ? new Response(JSON.stringify({ detail: 'Not here' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    : new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

const CLAUDE_OPTIONS = {
  sessionId: 'claude_fixture', agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh', fastMode: false,
  permissionMode: 'full-access', reportedPermissionMode: null, permissionModes: ['ask', 'accept-edits', 'auto', 'full-access'],
  interactionMode: 'default', planSupported: true,
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', isDefault: false, efforts: ['low', 'high', 'xhigh'],
      effortOptions: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }],
      description: 'Most capable for ambitious work', supportsFastMode: true },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', isDefault: true, efforts: [], description: 'Fast everyday work' },
  ],
  context: null,
} as unknown as ChatSettingsOptions;
const CONTEXT = chatContextUsage({ current: { used: {
  kind: 'report', model: 'claude-opus-5-5', usedTokens: 470_100, windowTokens: 1_000_000, percentage: 47, capturedAt: 1,
  categories: [{ name: 'Messages', tokens: 37_111 }, { name: 'MCP tools', tokens: 131_738, deferred: true },
    { name: 'Skills', tokens: 9_934 }, { name: 'Free space', tokens: 529_900 }],
} } })!;
const voice = (id: string, name: string, lang: string, engine: string, extra: Partial<SpeechVoice> = {}): SpeechVoice => ({
  id, name, description: '', language: '', locale: lang, gender: '', default: false, lang, engine, ...extra,
} as SpeechVoice);
const SPEECH = {
  sessionId: 'claude_fixture', language: 'en', voice: 'af_heart', engine: 'kokoro', pipeline: 'kokoro_parakeet_pvad',
  own: { language: null, voice: null }, default: { language: 'en', voice: 'af_heart', engine: 'kokoro' }, fallback: 'af_heart',
  languages: [
    { code: 'en', name: 'English', native: 'English', voices: 3, engines: ['kokoro'] },
    { code: 'es', name: 'Spanish', native: 'Español', voices: 1, engines: ['kokoro'] },
  ],
  voices: [
    voice('af_heart', 'Heart', 'en', 'kokoro', { locale: 'en-US', language: 'English', description: 'warm', gender: 'female' }),
    voice('bf_emma', 'Emma', 'en', 'kokoro', { locale: 'en-GB', language: 'English', description: 'crisp', gender: 'female' }),
    voice('am_adam', 'Adam', 'en', 'kokoro', { locale: 'en-US', language: 'English', gender: 'male' }),
    voice('ef_dora', 'Dora', 'es', 'kokoro', { locale: 'es-ES', language: 'Spanish', gender: 'female' }),
  ],
} as unknown as ChatSpeech;
const IMAGE = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#c9b99a"/><circle cx="320" cy="200" r="120" fill="#7a5c3e"/></svg>')}`;
const noop = () => {};

// ── opening a surface the way a person does ────────────────────────────────────────────────────────────────────

const settle = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));
async function press(selector: string, how: 'click' | 'context' = 'click') {
  for (let i = 0; i < 40; i += 1) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element) {
      if (how === 'context') {
        const box = element.getBoundingClientRect();
        element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.top + 8 }));
      } else element.click();
      await settle();
      return;
    }
    await settle(50);
  }
}

/** Runs once after the surface's page draws (StrictMode mounts twice; this opens once). */
function Opened({ open, children }: { open?: () => void | Promise<void>; children: ReactNode }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !open) return;
    done.current = true;
    void settle(200).then(open);
  }, [open]);
  return <>{children}</>;
}

/** A lifecycle action, run once (the real provider draws what it opens: its menu, its question, its line). */
function Lifecycle({ run }: { run: (lifecycle: ChatLifecycle, anchor: HTMLElement) => void }) {
  const lifecycle = useChatLifecycle();
  const anchor = useRef<HTMLButtonElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !lifecycle || !anchor.current) return;
    done.current = true;
    const at = anchor.current;
    void settle(200).then(() => run(lifecycle, at));
  }, [lifecycle, run]);
  return <button ref={anchor} type="button" className="fm-overlay-control" style={{ margin: 24 }}>A chat</button>;
}
const lifecycle = (run: (lifecycle: ChatLifecycle, anchor: HTMLElement) => void) => (
  <ChatLifecycleProvider chatState={() => 'working'} chatTitle={() => 'Fix the login page'} onClosed={noop} onOpened={noop} refreshTree={async () => {}}>
    <Lifecycle run={run} />
  </ChatLifecycleProvider>
);
const stubLifecycle: ChatLifecycle = {
  requestClose: noop, reopen: noop, startIn: noop, openInOrca: noop, pending: new Set(),
};
const shell = (open: () => Promise<void>) => (
  <Opened open={open}>
    <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={noop}><div /></CompanionShell>
  </Opened>
);
const pop = (width: number, className: string, label: string, close: () => void, children: ReactNode) => (
  <PopoverAt width={width} className={className} label={label} close={close}>{children}</PopoverAt>
);
/** A composer pop-over as its picker opens it (usePopover: the shared dismiss over the panel). */
function PopoverAt({ width, className, label, close, children }: { width: number; className: string; label: string; close: () => void; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useDismiss(true, close, [panel]);
  return <Popover onClose={className === 'fm-popover--context' ? undefined : close} {...(className.startsWith('fm-popover--model') ? { title: 'Model', icon: <Brain aria-hidden="true" /> } : className === 'fm-popover--menu' ? { title: label, icon: <ShieldCheck aria-hidden="true" /> } : className === 'fm-popover--voice' ? { title: 'Voice', icon: <Waveform aria-hidden="true" /> } : {})} place={{ left: 24, top: 24, width, maxHeight: 520 }} panel={panel} label={label} className={className}>{children}</Popover>;
}

// ── the surfaces, in the order the app shows them ──────────────────────────────────────────────────────────────

type Way = 'escape' | 'outside' | 'close';
type Item = Readonly<{
  name: string;
  kind: 'line' | 'menu' | 'window' | 'card';
  height?: number;
  /** The open surface, as the end-to-end pass finds it. */
  surface: string;
  /** How it closes; an agent's question closes only by its answer. */
  ways: readonly Way[];
  /** Pages of one surface shown side by side, each its own frame (1a, 1b, …). */
  pages?: readonly string[];
  render: (close: () => void, page?: string) => ReactNode;
}>;
const MENU: readonly Way[] = ['escape', 'outside'];
const ALL: readonly Way[] = ['escape', 'outside', 'close'];
const rail = (child: ReactNode) => (
  <div style={{ position: 'relative', padding: 24 }}><div style={{ position: 'absolute', left: 0, top: 24, bottom: 24, width: 16 }}>{child}</div></div>
);

const ITEMS: readonly Item[] = [
  // first launch and setup
  { name: 'Setup', kind: 'window', height: 760, surface: '.fr-panel', ways: ALL, pages: ['a', 'b', 'c'],
    render: (_close, page) => page === 'b' || page === 'c' ? (
      <Opened open={async () => {
        openSetup();
        if (page === 'c') { await settle(1200); await press('.fr-foot .fr-button--primary, .fr-foot .fm-overlay-control--primary'); }
      }}>
        <FirstRun fetcher={SETUP_ENGINE as never} />
      </Opened>
    ) : <Opened open={() => openSetup()}><FirstRun /></Opened> },
  { name: 'Setup · Remove consent', kind: 'card', height: 160, surface: '.fr-remove-consent', ways: MENU, render: () => (
    <Opened open={() => press('.fr-remove-button')}><div style={{ padding: 24 }}><RemoveBox label="Kokoro" kind="voice" onRemove={async () => {}} /></div></Opened>
  ) },
  { name: 'Setup · Downloads', kind: 'menu', height: 300, surface: '.fr-background-progress[open]', ways: MENU, render: () => (
    <Opened open={() => press('.fr-background-progress > summary')}>
      <DownloadsPill onRetry={noop} voice={null} rows={[
        { id: 'parakeet', label: 'Parakeet', kind: 'ears', group: 'ears', state: 'downloading', bytesDone: 0.9e9, bytesTotal: 2.5e9 },
        { id: 'kokoro', label: 'Kokoro', kind: 'voice', group: 'voice', state: 'queued', bytesDone: 0, bytesTotal: 0.35e9 },
      ] as never} />
    </Opened>
  ) },

  // the window and the rail
  { name: 'Connect an agent', kind: 'menu', height: 300, surface: '.fm-connect', ways: MENU,
    render: (close) => rail(<ConnectCard available={[{ ...ORCA, state: 'available', reason: 'Disconnected.' } as never]} onClose={close} />) },
  { name: 'An app’s status', kind: 'menu', height: 300, surface: '.fm-home-progress', ways: MENU,
    render: (close) => rail(<HomeProgressCard home={MYAPP} onClose={close} />) },
  { name: 'An app’s menu', kind: 'menu', height: 160, surface: '.fm-home-menu', ways: MENU,
    render: (close) => rail(<HomeMenu home={MYAPP} top={0} onClose={close} onShowProgress={noop} />) },
  { name: 'Disconnect an app', kind: 'menu', height: 160, surface: '.fm-home-menu', ways: MENU, render: (close) => (
    <Opened open={() => press('.fm-home-menu [role="menuitem"]:last-child')}>{rail(<HomeMenu home={MYAPP} top={0} onClose={close} />)}</Opened>
  ) },
  { name: 'Appearance', kind: 'menu', height: 520, surface: '.fm-menu[aria-label="Appearance"]', ways: MENU,
    render: () => shell(() => press('[data-appearance-trigger]')) },
  { name: 'Open in Orca', kind: 'menu', height: 200, surface: '.fm-menu--orca', ways: MENU, render: () => (
    <Opened open={() => press('.fm-orca-menu > button')}>
      <LifecycleContext.Provider value={stubLifecycle}><div className="fm-rail" style={{ position: 'absolute', top: 0, bottom: 0, width: 'var(--size-rail)', justifyContent: 'flex-end' }}><OrcaMenu /></div></LifecycleContext.Provider>
    </Opened>
  ) },
  { name: 'A workspace’s More', kind: 'menu', height: 200, surface: '.fm-ws-menu', ways: MENU, render: () => (
    <Opened open={() => press('.fm-ws-actions [aria-haspopup="menu"]')}>
      <LifecycleContext.Provider value={stubLifecycle}>
        <div className="fm-shell"><div style={{ position: 'relative', display: 'flex', justifyContent: 'flex-end', width: 280, padding: 24 }}>
          <WorkspaceActions workspace={{ id: 'orca-ws', name: 'login-fix', chats: [] } as never} />
        </div></div>
      </LifecycleContext.Provider>
    </Opened>
  ) },
  { name: 'The panel’s Key', kind: 'menu', height: 420, surface: '.fm-key[open]', ways: MENU, render: () => (
    <Opened open={() => press('.fm-key > summary')}>
      <div className="fm-shell" style={{ height: 400, width: 300 }}><OrcaPanel tree={null} error={null} selectedId={null} onSelect={noop} /></div>
    </Opened>
  ) },
  { name: 'Usage', kind: 'menu', height: 560, surface: '.fm-usage-panel', ways: MENU, render: () => (
    <Opened open={() => press('.fm-usage-strip button')}>
      <LifecycleContext.Provider value={stubLifecycle}>
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}><footer className="fm-usage-strip" aria-label="Usage"><UsageMeter /></footer></div>
      </LifecycleContext.Provider>
    </Opened>
  ) },
  { name: 'Models', kind: 'menu', height: 520, surface: '.fm-models-panel', ways: MENU, render: () => (
    <Opened open={() => press('.fm-models button')}>
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}><footer className="fm-usage-strip" aria-label="Usage" style={{ justifyContent: 'flex-end' }}><ModelsMeter /></footer></div>
    </Opened>
  ) },
  { name: 'A chat’s menu', kind: 'menu', height: 220, surface: '.fm-chat-menu', ways: MENU, render: () => lifecycle((l, at) => {
    const box = at.getBoundingClientRect();
    l.openChatMenu?.('orca-fixture-chat', { x: box.left, y: box.bottom + 4 });
  }) },
  { name: 'Stop and close?', kind: 'card', height: 140, surface: '.fm-close-confirm', ways: MENU,
    render: () => lifecycle((l, at) => l.requestClose('orca-fixture-chat', at, 'working')) },
  { name: 'A line that says what happened', kind: 'line', height: 140, surface: '.fm-lifecycle-toast', ways: ALL,
    render: () => lifecycle((l) => {
      l.notify?.('Closed “Fix the login page”');
      // A line goes by itself after a while; in the grid's frame it is said again, so it stays in view.
      if (window.parent !== window) setInterval(() => l.notify?.('Closed “Fix the login page”'), 3000);
    }) },
  { name: 'New chat', kind: 'window', height: 680, surface: '.fm-newchat', ways: ALL,
    render: () => lifecycle((l) => l.startIn({ worktreeId: 'orca-ws', name: 'login-fix', path: '/projects/login-fix' })) },
  { name: 'New chat · Add a project', kind: 'window', height: 560, surface: '.fm-newchat', ways: ALL, render: () => (
    <Opened open={() => press('[data-add-project]')}>
      {lifecycle((l) => l.startIn({ worktreeId: 'orca-ws', name: 'login-fix', path: '/projects/login-fix' }))}
    </Opened>
  ) },
  { name: 'Hand off', kind: 'window', height: 680, surface: '.fm-desktop-window', ways: ['escape', 'close'], render: (close) => (
    <AgentSessionContinuationDialog open agents={['claude', 'codex']} onOpenChange={(open) => { if (!open) close(); }} onStart={async () => false}
      request={{ source: { sourceAgent: 'codex', sourceTitle: 'Fix the login page', capturedText: 'context' },
        worktreeId: 'orca-ws', workspacePath: '/projects/login-fix', launchSource: 'gallery' } as never} />
  ) },

  // a chat and its composer
  { name: 'Chat settings', kind: 'menu', height: 220, surface: '.fm-chat-gear-menu', ways: MENU, render: () => (
    <Opened open={() => press('.fm-chat-gear-button')}><div style={{ display: 'flex', justifyContent: 'flex-end', padding: 24, width: 320 }}><ChatSettingsButton /></div></Opened>
  ) },
  { name: 'Permission', kind: 'menu', height: 280, surface: '.fm-popover', ways: MENU, render: (close) => pop(288, 'fm-popover--menu', 'Permission', close,
    <PermissionModeList modes={['ask', 'accept-edits', 'auto', 'full-access'] as never} agent="claude" current="full-access" disabled={false} onSelect={noop} />) },
  { name: 'Model', kind: 'menu', height: 420, surface: '.fm-popover', ways: MENU, render: (close) => pop(384, 'fm-popover--model fm-model-picker', 'Model', close,
    <ModelPanel options={CLAUDE_OPTIONS} pending={null} onSet={noop as never} onClose={close} />) },
  { name: 'Context', kind: 'menu', height: 320, surface: '.fm-popover', ways: MENU,
    render: (close) => pop(288, 'fm-popover--context', 'Context', close, <ContextUsageCard usage={CONTEXT} onClose={close} />) },
  { name: 'A queued message’s More', kind: 'menu', height: 260, surface: '.fm-queue-menu', ways: MENU, render: () => (
    <Opened open={() => press('[aria-label="More actions"]')}>
      <div style={{ padding: '120px 24px 24px' }}><OrcaQueuedMessageList controller={{
        cards: [{ messageId: 'queued', position: 1, state: 'waiting', hold: 'turn', text: 'Check the next page.' }],
        pause: null, queuePending: null, queueCapable: true, clearCapable: true, editCapable: true, isWorking: true,
        pending: () => null, resume: async () => true, clear: async () => true, remove: async () => {}, steer: async () => {},
        editor: undefined, edit: noop, steerHead: undefined,
      } as never} /></div>
    </Opened>
  ) },
  { name: 'An agent asks', kind: 'card', height: 200, surface: '.fm-approval-card, [data-approval]', ways: [], render: () => (
    <div style={{ padding: 24 }}><OrcaApprovalCard consent={{ requestId: 'permission', command: 'Run npm test?', description: 'In /projects/login-fix',
      options: [{ value: 'accept', label: 'Allow once' }, { value: 'acceptForSession', label: 'Always allow' }, { value: 'cancel', label: 'Reject' }] } as never} onAnswer={noop as never} /></div>
  ) },
  { name: 'An error', kind: 'line', height: 120, surface: '.fm-line', ways: ALL,
    render: (close) => <div style={{ padding: 24 }}><PaneAttentionRow error="Orca didn’t answer" onDismiss={close} /></div> },
  { name: 'Not live', kind: 'line', height: 120, surface: '.fm-line', ways: ALL,
    render: (close) => <div style={{ padding: 24 }}><NoticeLine className="fm-attention-line" onClose={close}>Not live · Orca stopped answering</NoticeLine></div> },
  { name: 'Convert an attachment', kind: 'line', height: 140, surface: '.fm-line', ways: ALL, render: (close) => (
    <div style={{ padding: 24 }}><ConvertOfferCard chatId="claude-code~fixture" files={[{ id: 'f1', name: 'photo.HEIC', path: '/tmp/photo.HEIC' }] as never} onConvert={noop} onKeep={close} /></div>
  ) },
  { name: 'A text attachment', kind: 'window', height: 560, surface: '.fm-text-dialog', ways: ALL, render: (close) => (
    <NativeChatTextAttachmentPreview path="/attachments/notes.txt" text={'The login page loses the session after a reload.\nSteps: sign in, reload, see the sign-in page again.\n'} sessionId={null} onClose={close} />
  ) },
  { name: 'An image', kind: 'window', height: 560, surface: '.fm-pz-dialog', ways: ALL,
    render: (close) => <PanZoomImageDialog open onOpenChange={(open) => { if (!open) close(); }} src={IMAGE} title="screenshot.png" showTitle /> },

  // voice
  { name: 'Voice for this chat', kind: 'menu', height: 420, surface: '.fm-popover', ways: MENU, render: (close) => pop(384, 'fm-popover--voice', 'Voice', close,
    <VoicePickerPanel speech={SPEECH} scope="chat" pending={false} error={null} playing={null} onScope={noop} onChoose={noop} onPlay={noop} />) },
  { name: 'Voice settings', kind: 'window', height: 760, surface: '.se-voice-settings-surface', ways: ALL, render: (close) => (
    <VoiceSettings open onOpenChange={(open) => { if (!open) close(); }} voiceEndpoint={null} voiceSupported isListening={false} voiceMode="conversation"
      onVoiceModeChange={noop} speechPipeline="kokoro_parakeet_pvad" onSpeechPipelineChange={noop} {...({} as never)} />
  ) },
  { name: 'Voice ID setup', kind: 'window', height: 560, surface: '.se-voice-enrollment-surface', ways: ALL,
    render: (close) => <VoiceEnrollmentDialog endpoint="" onDismiss={close} /> },

  // files
  { name: 'A file tab’s menu', kind: 'menu', height: 240, surface: '.fm-file-tab-menu', ways: MENU, render: (close) => (
    <FileTabMenu request={{ tabId: 'file:1', sessionId: 'claude-code~fixture', path: '/projects/login-fix/src/login.ts', x: 24, y: 24 }}
      onClose={close} onCloseTab={noop} onCloseOthers={noop} />
  ) },
];

// ── the page ───────────────────────────────────────────────────────────────────────────────────────────────────

function Switch() {
  const appearance = useAppearanceController(manifest);
  return (
    <div className="fm-surfaces-switch">
      <select aria-label="Theme" value={appearance.themeId} onChange={(event) => appearance.setTheme(event.target.value)}>
        {manifest.themeCatalog.map((theme) => <option key={theme.id} value={theme.id}>{(theme as { name?: string }).name ?? theme.id}</option>)}
      </select>
      {manifest.appearanceProjection.modes.map((mode) => (
        <button key={mode.id} type="button" className="fm-overlay-control" aria-pressed={appearance.mode === mode.id}
          onClick={() => appearance.setMode(mode.id)}>{mode.label}</button>
      ))}
    </div>
  );
}

function Grid() {
  return (
    <>
      <style>{`
        body { margin: 0; background: var(--background); }
        .fm-surfaces { display: grid; grid-template-columns: repeat(auto-fill, minmax(520px, 1fr)); grid-auto-flow: dense; gap: var(--space-6); padding: var(--space-12) var(--space-6) var(--space-6); }
        .fm-surfaces figure { margin: 0; display: grid; gap: var(--space-2); }
        .fm-surfaces figcaption { color: var(--text-secondary); font: var(--type-item-secondary); }
        .fm-surfaces figcaption b { color: var(--text-primary); font-weight: var(--font-weight-semibold); margin-right: var(--space-2); }
        .fm-surfaces iframe { width: 100%; border: var(--stroke) dashed var(--edge); border-radius: var(--overlay-radius); background: var(--background); }
        .fm-surfaces-variants { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-6); }
        .fm-surfaces-switch { position: fixed; top: var(--space-3); right: var(--space-6); z-index: 10; display: flex; gap: var(--space-2); align-items: center; }
        .fm-surfaces-switch select { height: var(--overlay-control-height); border: var(--stroke) solid var(--overlay-edge); border-radius: var(--overlay-item-radius); background: var(--overlay-surface); color: var(--type-item-tone); font: var(--type-item); }
      `}</style>
      <Switch />
      <main className="fm-surfaces">
        {ITEMS.map((item, index) => (
          item.pages ? (
            <figure key={item.name} style={{ gridColumn: '1 / -1' }}>
              <div className="fm-surfaces-variants">
                {item.pages.map((page) => (
                  <figure key={page}>
                    <figcaption><b>{`${index + 1}${page}`}</b>{item.name}</figcaption>
                    <iframe title={`${index + 1}${page} ${item.name}`} src={`?item=${index + 1}&page=${page}`} style={{ height: item.height ?? 360 }} />
                  </figure>
                ))}
              </div>
            </figure>
          ) : (
          <figure key={item.name} style={item.kind === 'window' ? { gridColumn: 'span 2' } : undefined}>
            <figcaption><b>{index + 1}</b>{item.name}</figcaption>
            <iframe title={`${index + 1} ${item.name}`} src={`?item=${index + 1}`} style={{ height: item.height ?? 360 }} />
          </figure>
          )
        ))}
      </main>
    </>
  );
}

function One({ item }: { item: Item }) {
  // The frame follows the page's theme and mode as they change (the appearance store is shared, by origin).
  useAppearanceController(manifest);
  const [, setTick] = useState(0);
  useEffect(() => {
    const sync = () => setTick((n) => n + 1);
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const [open, setOpen] = useState(true);
  return <>
    <style>{'body { margin: 0; background: var(--background); overflow: hidden; }'}</style>
    {open ? item.render(() => setOpen(false), new URLSearchParams(location.search).get('page') ?? undefined) : null}
  </>;
}

bootFireWindow();
// In the grid the frames take focus from one another; a menu that closes when its window loses focus would close
// there, so a frame keeps its blur to itself (the app's own window is never shared).
if (new URLSearchParams(location.search).has('item')) window.addEventListener('blur', (event) => event.stopImmediatePropagation(), true);
const which = Number(new URLSearchParams(location.search).get('item'));
const item = ITEMS[which - 1];
document.documentElement.dataset.surface = item ? `${which}` : 'grid';
// What the end-to-end pass (ways_out.mjs) reads: each surface's selector and its ways out.
(window as unknown as { __surfaces: unknown }).__surfaces = ITEMS.map(({ name, kind, surface, ways }) => ({ name, kind, surface, ways }));
if (item) document.documentElement.dataset.surfaceKind = item.kind;
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChatFloorProviders>
      {item ? <One item={item} /> : <Grid />}
    </ChatFloorProviders>
  </StrictMode>,
);
