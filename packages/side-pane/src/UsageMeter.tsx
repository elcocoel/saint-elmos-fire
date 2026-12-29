// Fire host file: Orca's usage meter, "a generous
// lift": every provider Orca reads, Compact/Detailed, Used/Remaining, the reset countdowns, Claude's scoped Fable
// limit, the refresh button and the "Usage" panel on click. The usage half of Orca's status bar
// (stablyai/orca @ ccd4592, StatusBarSurface.tsx:122-271, use-status-bar-controller.ts), drawn in the fire
// tokens (usage.css) with the marks Fire already has; the rest of Orca's bar stays in Orca.
//
// Data: the engine's GET /api/usage (Orca's cached rate limits) every POLL_MS while the page is visible, as Orca polls
// only while its window is focused; on opening (and at most every STALE_MS after) Orca's refresh of what is stale,
// as Orca's mobile client asks; the refresh button is Orca's refresh. An unreachable Orca says so (a warning on the
// meter), never an empty "all fine". Accounts, usage history and sign-in open Orca (Fire's Open in Orca). The limits of
// the connected apps' own accounts come in the same view (`apps` names them) and draw the same way, with Orca or without.
'use client';

import { getProviderDisplayName } from './orca/shared/usage-provider-windows';
import { ProviderIcon } from './orca/components/status-bar/tooltip';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { useDismiss } from '@elmo/ui/dismiss';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwise, Warning } from '@phosphor-icons/react';
import { useAccountRevision } from '@elmo/orca-client/live-usage';
import { useCompanionValue } from '@elmo/orca-client/companion-projection';
import { readChatUsage, readUsage, refreshUsage, UsageUnavailable, type UsageView } from '@elmo/orca-client/usage-api';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import type { ProviderRateLimits } from './orca/shared/rate-limit-types';
import {
  DEFAULT_STATUS_BAR_USAGE_MODE,
  normalizeStatusBarUsageMode,
  type StatusBarUsageMode,
} from './orca/shared/status-bar-usage-mode';
import {
  DEFAULT_USAGE_PERCENTAGE_DISPLAY,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay,
} from './orca/shared/usage-percentage-display';
import { useResetCountdownClock } from './orca/hooks/useResetCountdownClock';
import {
  getRosterProviders,
  isAnyUsageFetching,
  type UsageSnapshots,
  type UsageSetupFacts,
} from './orca/components/status-bar/status-bar-provider-visibility';
import { getUsageTone, ProviderSegment } from './orca/components/status-bar/StatusBarProviderSegment';
import { getUsageUnitLabelState, UsageUnitLabel, usageChipShowsPercentage } from './orca/components/status-bar/usage-unit-label';
import { UsageRosterPanel } from './orca/components/status-bar/UsageRosterPanel';
import { ProviderPanel } from './orca/components/status-bar/tooltip';
import { usedSections } from './orca/components/status-bar/usage-roster-sections';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange, runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import './usage.css';

/** How often the page reads Orca's cached state while visible (the engine keeps each read 30 s). */
export const POLL_MS = 60_000;
/** How often an open page asks Orca to refresh what is stale (Orca's own poll interval; the engine enforces it too). */
export const STALE_MS = 15 * 60_000;

const MODE_KEY = 'elmo.usage.mode';
const DISPLAY_KEY = 'elmo.usage.display';

/** The open panel, wherever it is drawn. */
const PANEL = '.fm-usage-panel';
/** The room kept between the panel and the window's edge, px. */
const EDGE = 8;

/** The panel's left edge: its trigger's, moved in as far as it takes for all of the panel's width to show. */
export function panelLeft(trigger: number, width: number, view: number): number {
  return Math.max(EDGE, Math.min(trigger, view - width - EDGE));
}

/** A provider's details, beside the panel; where the window ends before them (an iPhone), moved in until they show whole,
 *  over the panel. */
function UsageFlyout({ provider, bottom, children }: { provider: string; bottom: number; children: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = card.current;
    if (!node?.getBoundingClientRect) return;
    node.style.translate = '';
    const box = node.getBoundingClientRect();
    const x = panelLeft(box.left, box.width, window.innerWidth) - box.left;
    const y = Math.max(0, EDGE - box.top);
    if (x || y) node.style.translate = `${x}px ${y}px`; // ui-gate-ok: a measured distance, not a size of the design
  });
  return <div className="fm-usage-flyout" role="menu" aria-label={`${provider} usage details`} style={{ bottom }} ref={card}>{children}</div>;
}

function readPref(key: string): unknown {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writePref(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* the choice lasts this visit */ }
}

type Status = { view: UsageView<ProviderRateLimits> | null; error: string | null };

/** Current usage comes from the engine's account projection. Older engines have the visible read. */
export function useUsage() {
  const [status, setStatus] = useState<Status>({ view: null, error: null });
  const projected = useCompanionValue((snapshot) => snapshot?.usage) as Status | undefined;
  const published = projected !== undefined;
  const [refreshing, setRefreshing] = useState(false);
  const lastStale = useRef(0);
  const alive = useRef(true);
  const request = useRef(0);
  const revision = useAccountRevision();
  const hasStream = useRef(false);
  hasStream.current = revision > 0;

  const take = useCallback(async (read: () => Promise<UsageView<ProviderRateLimits>>) => {
    const sequence = ++request.current;
    try {
      const view = await read();
      if (alive.current && request.current === sequence) setStatus({ view, error: null });
    } catch (error) {
      // Keep the last reading on screen, marked; with none, the meter says Orca isn't answering.
      const message = error instanceof UsageUnavailable ? error.message : 'Usage didn’t load';
      if (alive.current && request.current === sequence) setStatus((was) => ({ view: was.view, error: message }));
    }
  }, []);

  const tick = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!revision && Date.now() - lastStale.current >= STALE_MS) {
      lastStale.current = Date.now();
      // Orca's own cache first (instant), then what its stale refresh brings (Orca waits at most 10 s).
      void take(() => readUsage<ProviderRateLimits>()).then(() => {
        if (alive.current && !hasStream.current) void take(() => refreshUsage<ProviderRateLimits>(true));
      });
      return;
    }
    void take(() => readUsage<ProviderRateLimits>());
  }, [take, revision]);

  useEffect(() => {
    alive.current = true;
    if (published) return () => { alive.current = false; };
    // A page without a live document (a renderer test) reads once and doesn't poll.
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      tick();
      return () => { alive.current = false; };
    }
    const first = window.setTimeout(tick, 300);
    const timer = window.setInterval(tick, POLL_MS);
    const visible = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      alive.current = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [tick, published]);

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await take(() => refreshUsage<ProviderRateLimits>(false));
    } finally {
      if (alive.current) setRefreshing(false);
    }
  }, [refreshing, take]);

  return { ...(projected ?? status), refreshing, refresh };
}

function usePref<T extends string>(key: string, normalize: (value: unknown) => T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => normalize(typeof window === 'undefined' ? null : readPref(key)));
  const set = useCallback((next: T) => { setValue(next); writePref(key, next); }, [key]);
  return [value, set];
}

/** `short` (a phone, CompanionShell): Orca's own Compact chips (each provider's mark and its headline figure), no unit
 *  label and no refresh button, so the usage fits the screen's rounded foot and still says where it stands. */
export function UsageMeter({ short = false, sessionId, onUsageDetails }: {
  short?: boolean; sessionId?: string; onUsageDetails?: () => void;
} = {}) {
  const { view, error, refreshing, refresh } = useUsage();
  const lifecycle = useChatLifecycle();
  const [chosenMode, setMode] = usePref<StatusBarUsageMode>(MODE_KEY, normalizeStatusBarUsageMode);
  const mode: StatusBarUsageMode = short ? 'compact' : chosenMode;
  const [display, setDisplay] = usePref<UsagePercentageDisplay>(DISPLAY_KEY, normalizeUsagePercentageDisplay);
  const [open, setOpen] = useState(false);
  const revision = useAccountRevision();
  const [reading, setReading] = useState<{ id: string; limits: ProviderRateLimits | null } | null>(null);
  const chatRevision = open ? revision : 0;
  const chatLimits = reading?.id === sessionId ? reading?.limits : null;
  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    void readChatUsage<ProviderRateLimits>(sessionId, controller.signal).catch(() => null).then((limits) => {
      if (!controller.signal.aborted) setReading({ id: sessionId, limits });
    });
    return () => controller.abort();
  }, [sessionId, chatRevision]);

  const [details, setDetails] = useState<ProviderRateLimits['provider'] | null>(null);
  // The panel opens above its trigger, fixed to the window, so the strip's clipping can't cut it. It is drawn where the
  // window's other menus are, in the body: there an iPhone's or iPad's own message box, which lies over the page just
  // above the strip, sees it come and makes way (native-box/AppBox.tsx looks when the body's children change).
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => { setOpen(false); setDetails(null); }, []);
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [open, close]);
  // Escape closes the open details first (their own layer, over the panel's); a press outside closes both.
  useDismiss(open, close, [root, PANEL]);
  useDismiss(open && details !== null, () => setDetails(null), [root], { outside: false });
  // Wholly in the window: an iPhone's trigger stands at mid screen, and the panel ran past the right edge from there.
  useLayoutEffect(() => {
    const width = open && anchor ? document.querySelector<HTMLElement>(PANEL)?.offsetWidth : undefined;
    if (!anchor || width === undefined) return;
    const left = panelLeft(anchor.left, width, window.innerWidth);
    if (left !== anchor.left) setAnchor({ ...anchor, left });
  }, [open, anchor]);

  const snapshots = (view?.rateLimits ?? {}) as UsageSnapshots;
  const facts = (view?.configured ?? null) as UsageSetupFacts | null;
  const providers = view ? getRosterProviders(snapshots, facts) : [];
  /** Orca's own reading: its accounts are managed, and signed in to, in Orca. A connected app's are not. */
  const fromOrca = (p: ProviderRateLimits) => !view?.orcaOff && !Object.keys(view?.apps ?? {}).some((key) => snapshots[key] === p);
  // One clock for every chip's countdown, scheduled at the next label boundary (Orca's useResetCountdownClock).
  const now = useResetCountdownClock(providers.flatMap((p) => usedSections(p).map((s) => s.window.resetsAt)));
  const fetching = refreshing || isAnyUsageFetching(snapshots);

  const openOrca = (action: 'accounts' | 'usage' | 'sign-in') => {
    close();
    lifecycle?.openInOrca(action);
  };
  // The strip's buttons as commands (the window as data): usage.open and usage.refresh.
  const shown = view?.off && !chatLimits ? 'off' : !view && !chatLimits ? 'unread'
    : !chatLimits && providers.length === 0 ? 'empty' : 'meter';
  /** The Usage button: its details open or close under it; with nothing to show, Orca opens at its sign-in. */
  const toggleUsage = () => {
    if (shown === 'empty') { openOrca('sign-in'); return; }
    const button = trigger.current;
    if (button) {
      const rect = button.getBoundingClientRect();
      setAnchor({ left: Math.max(EDGE, rect.left), bottom: Math.max(EDGE, window.innerHeight - rect.top + EDGE) });
    }
    setOpen((was) => !was);
    setDetails(null);
  };
  const usageNow = useRef({ shown, open, toggleUsage, refresh, close });
  usageNow.current = { shown, open, toggleUsage, refresh, close };
  useEffect(() => {
    const now = () => usageNow.current;
    const offs = [
      surfaceActions.register(action('usage.open', 'Open or close the usage details on the strip at the window’s foot, as its Usage button does (with no agent signed in yet, Orca opens at its sign-in). undo closes them again.', {}, [], (_args, context) => {
        const h = now();
        if (h.shown === 'off' || h.shown === 'unread') return fail('unavailable', 'There is no usage to show now.');
        const was = h.open;
        const done = beginChange(context);
        h.toggleUsage();
        if (h.shown === 'meter') done(was ? 'closing the usage' : 'opening the usage', () => { if (now().open !== was) now().toggleUsage(); });
        return ok({ said: h.shown === 'empty' ? 'Orca is open at its sign-in.' : was ? 'The usage details are closed.' : 'The usage details are open.', ...(h.shown === 'meter' ? { undo: 'undo' } : {}) });
      })),
      surfaceActions.register(action('usage.refresh', 'Read the usage again now (Refresh rate limits). Nothing to undo.', {}, [], async () => {
        await now().refresh();
        return ok({ said: 'The usage is read again.' });
      })),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  // Orca unreachable and nothing read yet: say so, never an empty "all fine".
  if (!view && !chatLimits) {
    return error ? (
      <div className="fm-usage" data-usage-state="unreachable">
        <span className="fm-usage-unreachable" title={error}>
          <Warning aria-hidden="true" className="fm-usage-warn" />
          Usage didn’t load
        </span>
      </div>
    ) : null;
  }

  // Orca off, not on this Mac, or closed: the meter is Orca's, so there's nothing to draw.
  if (view?.off && !chatLimits) return null;

  if (!chatLimits && providers.length === 0) {
    // Only connected apps, none with a limit: nothing to set up in Orca here.
    if (view?.orcaOff) return null;
    return (
      <div className="fm-usage" data-usage-state="empty">
        <button type="button" className="fm-usage-trigger fm-usage-setup" data-command="usage.open" onClick={() => void runCommand('usage.open')} title="Sign in to an agent in Orca">
          Usage · set up in Orca
        </button>
      </div>
    );
  }

  const unitLabel = getUsageUnitLabelState(providers, [], mode);
  return (
    <div className="fm-usage" data-usage-state={error ? 'stale' : 'ok'} ref={root}>
      <button
        type="button"
        ref={trigger}
        className="fm-usage-trigger"
        aria-label="Usage"
        aria-haspopup="menu"
        aria-expanded={open}
        title={error ? `${error.replace(/\.$/, '')}. Last known` : undefined}
        data-command="usage.open"
        onClick={() => void runCommand('usage.open')}
      >
        {unitLabel !== 'absent' && !short ? <UsageUnitLabel collapsed={false} display={display} /> : null}
        {!providers.length && chatLimits ? <ProviderSegment p={chatLimits} compact={short} display={display} mode={mode} now={now} /> : null}
        {providers.map((p) => (
          <span
            key={p.provider}
            data-usage-chip={p.provider}
            data-usage-urgent={getUsageTone(p) === 'urgent'}
            data-usage-percentage={usageChipShowsPercentage(p, mode)}
            className="fm-usage-chip-slot"
          >
            <ProviderSegment p={p} compact={short} display={display} mode={mode} now={now} />
          </span>
        ))}
        {error ? <Warning className="fm-usage-warn" aria-label="Orca isn’t answering. Last known" /> : null}
      </button>
      {short ? null : <button
        type="button"
        className="fm-usage-icon-button"
        aria-label="Refresh rate limits"
        title="Refresh usage data"
        disabled={refreshing}
        data-command="usage.refresh"
        onClick={() => void runCommand('usage.refresh')}
      >
        <ArrowClockwise aria-hidden="true" className={fetching ? 'fm-usage-spin' : undefined} />
      </button>}
      {open ? ((panel) => anchor ? createPortal(panel, document.body) : panel)(
        <UsageRosterPanel
          onClose={close}
          providers={providers}
          chatLimits={chatLimits}
          display={display}
          onDisplayChange={setDisplay}
          statusBarUsageMode={mode}
          onStatusBarUsageModeChange={setMode}
          isRefreshing={fetching}
          onRefresh={() => void refresh()}
          onSignIn={() => openOrca('sign-in')}
          onManageAccounts={view?.orcaOff ? undefined : () => openOrca('accounts')}
          onUsageDetails={onUsageDetails ? () => { close(); onUsageDetails(); } : view?.orcaOff ? undefined : () => openOrca('usage')}
          openProvider={details}
          onOpenProvider={setDetails}
          style={anchor ? { position: 'fixed', left: anchor.left, bottom: anchor.bottom } : undefined}
          renderDetails={(p, bottom) => (
            <UsageFlyout provider={p.provider} bottom={bottom}>
              <SurfaceHead icon={<ProviderIcon provider={p.provider} />} title={getProviderDisplayName(p)} onClose={() => setDetails(null)} />
              <ProviderPanel p={p} usagePercentageDisplay={display} />
              {(p.provider === 'claude' || p.provider === 'codex') && fromOrca(p) ? (
                <>
                  <div className="fm-usage-rule" />
                  {/* Orca's Claude and Codex details switch accounts; Fire opens Orca for it. */}
                  <button type="button" role="menuitem" className="fm-usage-link" onClick={() => openOrca('accounts')}>
                    Switch account in Orca…
                  </button>
                </>
              ) : null}
            </UsageFlyout>
          )}
        />,
      ) : null}
    </div>
  );
}

export { DEFAULT_STATUS_BAR_USAGE_MODE, DEFAULT_USAGE_PERCENTAGE_DISPLAY };
