// fire: the first run. Alpha (what everyone downloads) has one plain page, PlainSetup.tsx: who to talk to, and the
// voice. Connecting an app there downloads the voice too; nothing is saved, downloaded or connected before it. Dev has two:
//   1. Review the languages, RAM and download plan. Accepting starts missing software in the background.
//   2. Your agent: connecting the agent is the page's main thing, each app with its live
//      state; the theme stays, secondary. Its button connects what is ticked.
// Both stay open after a connection, for another app, until Done. Setup starts no chat, sends no message to any app and
// leaves the microphone off: after it the person is in the window, and the first chat is theirs to start.
// Moving between dev's pages: the left and right arrow keys move back and forward, Return moves forward and Escape closes;
// a click on the panel's right edge moves forward and its left
// edge back, like a story. Continue stays, but nothing depends on finding it. Closed any of those ways, it opens again
// where it was; after Done it starts from the top.
// It opens by itself on a fresh Fire (nothing connected, no box installed: the engine says `fresh`), and on asking:
// the rail's setup button, Voice settings' "Run setup again", or `?first-run`. On an install that has things it shows
// what's there (a box installed is kept, an app connected says so) and changes only what the user picks.
'use client';

import { pickerThemes } from '@elmo/ui/ThemePicker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import type { SettingsManifest } from '@/settings/manifest';
import { useAppearanceController } from '@/lib/appearance/useAppearanceMode';
import { useVoicePreferences } from '@/lib/voice/voice-preferences';
import { actionLabel, actOnHome, downloadApp, fetchHomes, progressWords, refreshHomes, watchHomes, type AppDownload, type Home } from '@elmo/orca-client/homes';
import { desktopWindows, FirstRunOverlay, FirstRunPanel, type DownloadCue } from './FirstRunPanel';
import { DownloadsPill, useDownloads } from './DownloadsList';
import { AppsFrame, COPY, Later, Next, SettleFrame, WelcomeVoice, type AppRow, type FrameNav, type SetupAppearance } from './frames';
import { PLAIN_COPY, PlainSetup, SetupLine } from './PlainSetup';
import { SetupSurface } from './SetupSurface';
import { usePlainVoice } from './plain-voice';
import { cancelDownload, pressFailure, removeBox, startDownload, type Download, type Failure } from './downloads';
import { useVoiceNews, useVoiceReady, useVoiceReadyFeed } from './voice-ready';
import { engineFetch, engineRequest, failedRequest, plainReason, reasonFromStatus, RequestError, requestLine } from '@elmo/orca-client/request-error';
import { fetchChooser, isPreset, languageAdvice, selectLanguages, pickedBoxes, saveLanguages, turnLanguageAddOn, type ChooserAnswer, type Mode, type Preset } from './chooser';
import { askedInAddress, closeSetup, followHere, followingHere, forgetAddressFlag, openSetup, useOutside, useSetupOpen } from './setup-store';
import { RunSetupInVoiceSettings } from './RunSetupInVoiceSettings';
import { clipFor } from './welcome-clips';
import { fetchFirstRun, type Fetch, type FirstRunPlan } from './voice-set';

const manifest = settingsManifest as unknown as SettingsManifest;
const STEPS = 2;
const POLL_MS = 1_000;
/** How long a pressed app may take to connect before its row says it hasn't. */
const CONNECT_WAIT_MS = 60_000;
// A cold Windows box check can use 15 seconds to start and another 15 to stop and reap the check.
const SETUP_READ_TIMEOUT_MS = 35_000;
/** Page two's first moment, in which its buttons ignore presses: a Continue pressed twice on page one (the button sits
 *  where Continue was) must never connect an app or close setup (each needs its own moment of consent). */
const ARRIVAL_GUARD_MS = 800;
/** The steps the person finishes in the app's own window, terminal or page (connection_setup.FINISHED_IN_APP): pressed,
 *  page two waits for them and connects the app by itself. */
const FINISHED_IN_APP = new Set(['sign-in', 'open-code', 'open-claude', 'finish-hermes', 'access', 'quota']);

export type FirstRunProps = {
  permissions?: React.ReactNode;
  onClose?: () => void;
  /** The preview harness: another Mac's memory to try the sets on. */
  memoryGb?: number;
  /** The preview harness: open from the start, and never closed. */
  alwaysOpen?: boolean;
  fetcher?: Fetch;
};

/** The apps pane's rows, from the engine's homes: offered (on this machine, not connected), connected, or on its way.
 *  A found built-in app's "connect" is no step for the person: the engine names it for the "+"
 *  card's one click, and here it is the ticked box itself, so the app is ticked and connects like any other. */
/** Each language's advice: what adding it needs with the picks, and, for one the engine speaks with its fallback's voice
 *  in this answer (Português (Portugal) without VoxCPM2), its line. Advice only: every language stays pickable. */
function withHeld(answer: ChooserAnswer, advice?: ReadonlyMap<string, string>): ReadonlyMap<string, string> | undefined {
  if (!answer.held?.length) return advice;
  const names = new Map(answer.languages.map((row) => [row.id, row.name]));
  const line = (id: string) => answer.notices?.find((notice) => notice.startsWith(names.get(id) ?? id));
  return new Map([...(advice ?? []), ...answer.held.flatMap((id) => { const said = line(id); return said ? [[id, said] as const] : []; })]);
}

/** An app's press that failed: the engine's own words, else what is known, with the short sentence for its tile. */
/** The first read failed: said once, with the engine's reason when it gave one. */
const setupFailed = (reason: string) => [PLAIN_COPY.failed, ...(reason === reasonFromStatus(500) ? [] : [plainReason(reason)])].join(' ');

export function appFailure(name: string, failed: unknown): Failure {
  const failure = pressFailure(failed, PLAIN_COPY.unanswered, PLAIN_COPY.timedOut(name));
  const short = failure.error === PLAIN_COPY.unanswered ? PLAIN_COPY.unansweredShort : failure.error === PLAIN_COPY.timedOut(name) ? PLAIN_COPY.timedOutShort : undefined;
  return { ...failure, ...(short ? { errorShort: short } : {}) };
}

export function appRows(homes: readonly Home[], connecting: ReadonlySet<string>, errors: Readonly<Record<string, string>>, failures: Readonly<Record<string, Failure>> = {}): AppRow[] {
  return homes.filter((h) => h.state !== 'leaving').map((h) => {
    const action = h.action === 'connect' ? undefined : h.action;
    const connected = h.state === 'connected' && !action;
    const waiting = !action && h.state === 'available' && connecting.has(h.id) && !errors[h.id];
    const words = connected || action ? undefined : waiting ? 'Connecting' : h.state === 'available' ? undefined
      : h.state === 'not connected' || h.state === 'waiting' ? (h.reason || progressWords(h)) : progressWords(h);
    const press = errors[h.id] && failures[h.id]?.error === errors[h.id] ? failures[h.id] : undefined;
    const details = press?.errorDetails || h.details;
    const short = { [PLAIN_COPY.timedOut(h.name)]: PLAIN_COPY.timedOutShort, ...(h.reason && h.short ? { [h.reason]: h.short } : {}), ...(h.note && h.noteShort ? { [h.note]: h.noteShort } : {}), ...(press?.errorShort ? { [press.error]: press.errorShort } : {}) };
    return { id: h.id, name: h.name, agent: h.agent, short, offered: (!!action || h.state === 'available') && !waiting, connected, words,
      ...(action ? { action, reason: h.reason, ...(h.step ? { step: h.step } : {}), ...(h.bytes ? { bytes: h.bytes } : {}), ...(h.with ? { with: h.with } : {}) } : connected && h.note ? { reason: h.note } : {}),
      ...(h.secondaryAction ? { secondaryAction: h.secondaryAction } : {}),
      ...(h.account ? {account: h.account} : {}), ...(details ? { details } : {}), error: errors[h.id] };
  });
}

/** An app download's row in the downloads list (its id prefixed, apart from the voice boxes'). */
const APP_ROW = 'app:';

/** Where an app the user asked to download stands: its installer running, failed (with Try again), or through (it then
 *  connects, or asks for its sign-in, like a found app). */
export function installState(id: string, homes: readonly Home[], errors: Readonly<Record<string, string>>): 'installing' | 'failed' | 'ready' {
  if (errors[id]) return 'failed';
  const home = homes.find((h) => h.id === id);
  if (!home || home.action === 'installing') return 'installing';
  return home.action === 'retry-install' ? 'failed' : 'ready';
}

/** The apps the user asked to download, as rows of the downloads list: name, size, state; a failure's words. */
export function appInstalls(requested: ReadonlyMap<string, AppDownload>, homes: readonly Home[],
  errors: Readonly<Record<string, string>>): Download[] {
  return [...requested.values()].map((app): Download => {
    const state = installState(app.id, homes, errors);
    const home = homes.find((h) => h.id === app.id);
    const error = errors[app.id] || (state === 'failed' ? home?.reason : undefined);
    const asks = state === 'ready' && !!home?.action && home.action !== 'connect';
    return { id: APP_ROW + app.id, label: app.name, kind: 'app', group: 'apps', state, bytesDone: 0,
      bytesTotal: app.bytes ?? 0, ...(error ? { error } : {}), ...(asks ? { asks } : {}) };
  });
}

/** The app page two's main line is about: the first connected one, else the first on its way. */
export function agentApp(rows: readonly AppRow[], connecting: ReadonlySet<string>): AppRow | null {
  return rows.find((row) => row.connected) ?? rows.find((row) => connecting.has(row.id) && !row.error && !row.action) ?? null;
}

/** The agent's pill: its app, and where its connection stands. */
function connectionCue(agent: AppRow | null): DownloadCue | undefined {
  if (!agent) return undefined;
  if (agent.error) return { label: agent.name, percent: 0, note: "didn't connect" };
  if (agent.connected) return { label: agent.name, percent: 100, note: 'connected' };
  return { label: agent.name, percent: 0, note: 'connecting' };
}

/** A key the panel moves on: the arrows back and forward, Return forward, Escape out. Keys typed into a
 *  text field are the field's, and Return on a button or link presses it. */
export function keyMove(key: string, target: { tagName?: string; type?: string; value?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null } | null):
  'back' | 'next' | 'close' | null {
  const tag = (target?.tagName ?? '').toUpperCase();
  const typing = tag === 'TEXTAREA' || tag === 'SELECT' || !!target?.isContentEditable
    || (tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((target?.type ?? 'text').toLowerCase()));
  if (key === 'Escape') return tag === 'INPUT' && target?.type === 'search' && target.value ? null : 'close';
  if (typing) return null;
  if (key === 'ArrowRight') return 'next';
  if (key === 'ArrowLeft') return 'back';
  if (key === 'Enter') {
    // A button presses (a choice not yet made is made); a choice already made, a tick box or the panel moves on.
    const chosen = target?.getAttribute?.('role') === 'radio' && target?.getAttribute?.('aria-checked') === 'true';
    return tag === 'A' || tag === 'SUMMARY' || (tag === 'BUTTON' && !chosen) ? null : 'next';
  }
  return null;
}

/** The first run: mounted once in the door (Fire's CompanionFloor), drawn only while open. */
export function FirstRun({ onClose, memoryGb, alwaysOpen = false, fetcher = fetch, permissions }: FirstRunProps) {
  const stored = useSetupOpen();
  const open = alwaysOpen || stored;
  const prefs = useVoicePreferences();
  const pipelineRef = useRef(prefs.speechPipeline);
  pipelineRef.current = prefs.speechPipeline;
  const appearance = useAppearanceController(manifest);
  // By itself on a fresh Fire, or when the address asks (`?first-run`).
  useEffect(() => {
    if (alwaysOpen) return;
    let live = true;
    if (askedInAddress()) {
      const timer = setTimeout(openSetup, 0); // after the voice preferences have read the stored box
      return () => clearTimeout(timer);
    }
    fetchFirstRun({ pipeline: pipelineRef.current }, fetcher).then((plan) => { if (live && plan.fresh) openSetup(); }, () => {});
    return () => { live = false; };
  }, [alwaysOpen, fetcher]);

  const [step, setStep] = useState(0);
  const [plan, setPlan] = useState<FirstRunPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  /** A read failed or timed out before setup had anything to show: read again (the failure's line stays up meanwhile,
   *  with Try again). One read at a time: each failure asks once. */
  const askAgain = useCallback(() => { setTimeout(() => setRetry((attempt) => attempt + 1), POLL_MS); }, []);
  const plainVoice = useRef<{ reset: () => void } | null>(null);
  /** Done was pressed: the next opening starts from the top. Closed any other way, it opens where it was. */
  const finished = useRef(false);

  // ── 1 · the chooser: the languages, the mode, the person's own ticks; the engine answers the rest ──
  /** The languages needed and nice to have, and how much of the Mac to use (a usage level): one state, so a change
   *  asks the engine once. Null until the engine preselects (what was chosen last time, else the Mac's own language). */
  const [settled, setSettled] = useState<{ need: string[]; nice: string[]; level: string; budgetGb?: number | null } | null>(null);
  const need = settled?.need ?? null;
  const nice = settled?.nice ?? null;
  const budgetGb = settled?.budgetGb ?? null;
  const level = settled?.level ?? null;
  const [mode, setMode] = useState<Mode | null>(null);
  const manualChoice = useRef(false);
  const [mine, setMine] = useState<string[]>([]);
  const [answer, setAnswer] = useState<ChooserAnswer | null>(null);
  const [chooserError, setChooserError] = useState<string | null>(null);
  /** The person changed something: from then on the pick is theirs (an install that has things changes nothing before). */
  const [touched, setTouched] = useState(false);
  /** Each opening's read of the engine: the chooser is asked again with it (what's installed may have changed). */
  const [readings, setReadings] = useState(0);
  /** "Try again" after a failed read: the same draft is asked again (the question is unchanged; only this moves). */
  const [chooserAttempt, setChooserAttempt] = useState(0);
  /** The question the answer drawn now came from: asking it again would answer the same. */
  const answered = useRef<string | null>(null);

  // Each opening reads the engine afresh, with the box chosen now (an installed one is kept as it is).
  useEffect(() => {
    if (!open) return;
    let live = true;
    if (finished.current) {
      finished.current = false;
      setStep(0);
      setSettled(null);
      setMode(null);
      setMine([]);
      manualChoice.current = false;
      setAnswer(null);
      setTouched(false);
      plainVoice.current?.reset();
    }
    fetchFirstRun({ pipeline: pipelineRef.current, memoryGb }, fetcher, AbortSignal.timeout(SETUP_READ_TIMEOUT_MS)).then((next) => {
      if (!live) return;
      setPlanError(null);
      setPlan(next);
      setReadings((n) => n + 1);
      if (next.edition === 'alpha' && next.voiceChoices?.length) {
        // Alpha's first question names its voices; usePlainVoice asks what each of them downloads.
        setMode((was) => was ?? 'standard');
      } else if (next.manualModels && need === null) {
        manualChoice.current = true;
        setMine([...next.manualModels]);
        setMode('mine');
      } else setMode((was) => was ?? (next.fresh ? 'standard' : 'mine'));
    }, (failed) => {
      if (!live) return;
      setPlanError(failed instanceof Error ? failed.message : String(failed));
      askAgain();
    });
    return () => { live = false; };
  }, [open, memoryGb, fetcher, retry]);

  const needKey = need?.join(',') ?? null;
  const niceKey = nice?.join(',') ?? null;
  const mineKey = mine.join(',');
  useEffect(() => {
    if (!open || !plan || !mode) return;
    const question = JSON.stringify([needKey, niceKey, level, budgetGb, mode, mineKey, readings, memoryGb ?? null]);
    if (question === answered.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SETUP_READ_TIMEOUT_MS)]);
    const ask = { level, budgetGb, mode, picked: manualChoice.current ? mine : undefined, pipeline: isPreset(mode) ? null : pipelineRef.current, memoryGb };
    // Every language and box the person picks is kept, whatever the allowance (setup never refuses a
    // choice; what doesn't fit is said, never undone).
    fetchChooser({ ...ask, need, nice }, fetcher, signal).then((next) => {
      if (controller.signal.aborted) return; // a later question is on its way
      setChooserError(null);
      answered.current = question;
      if (needKey !== next.need.join(',') || niceKey !== next.nice.join(',') || level !== next.level || budgetGb !== (next.explicitBudgetGb ?? null)) {
        answered.current = JSON.stringify([next.need.join(','), next.nice.join(','), next.level, next.explicitBudgetGb ?? null, mode, mineKey, readings, memoryGb ?? null]);
        setSettled({ need: [...next.need], nice: [...next.nice], level: next.level, budgetGb: next.explicitBudgetGb });
      }
      setAnswer(next);
    }).catch((failed) => {
      if (controller.signal.aborted) return;
      // Nothing changes under the person: their languages, allowance, mode and ticks stay as they left
      // them. The error stays up; the answer on screen is stale, so nothing acts on its install plan (currentPlan) and
      // Continue gives way to Try again, which asks the same draft again.
      setChooserError(failed instanceof Error ? failed.message : String(failed));
      if (!answer) askAgain();
    });
    return () => controller.abort();
  }, [open, plan, readings, mode, needKey, niceKey, level, budgetGb, mineKey, memoryGb, fetcher, chooserAttempt]); // eslint-disable-line react-hooks/exhaustive-deps -- keyed

  // Alpha: Light or Better, with their sizes (plain-voice.ts). Null in dev, and before the engine's first answer.
  const choices = plan?.edition === 'alpha' ? answer?.voiceChoices ?? null : null;
  const voice = usePlainVoice({ open, base: choices ? answer : null, plan, pipeline: prefs.speechPipeline, memoryGb, fetcher });
  plainVoice.current = voice;
  // The person gave the line on this page to their AI: what it does shows here, its app, voice and add-on with it.
  const outside = useOutside();
  const followed = open && followingHere() && (outside?.state === 'going' || outside?.state === 'done') ? outside : null;
  useEffect(() => {
    if (followed) voice.follow({ voice: followed.voice ?? null, addOn: followed.addOn ?? null });
  }, [followed?.at, followed?.voice, followed?.addOn]); // eslint-disable-line react-hooks/exhaustive-deps -- follow is a setter

  const [availability, setAvailability] = useState<{ forAnswer: ChooserAnswer; advice?: ReadonlyMap<string, string> } | null>(null);
  useEffect(() => {
    if (!open || step !== 0 || !answer || choices) return;
    const controller = new AbortController();
    languageAdvice(answer, fetcher, controller.signal).then((advice) => {
      if (!controller.signal.aborted) setAvailability({ forAnswer: answer, advice });
    }, () => {
      // No estimate is no advice: every language stays pickable either way.
      if (!controller.signal.aborted) setAvailability({ forAnswer: answer });
    });
    return () => controller.abort();
  }, [open, step, answer, fetcher]);

  const select = (ids: string[], selected: boolean) => {
    if (!answer) return;
    setTouched(true);
    setSettled((current) => ({
      ...selectLanguages(current?.need ?? answer.need, current?.nice ?? answer.nice, ids, selected),
      level: current?.level ?? answer.level, budgetGb: current?.budgetGb ?? answer.explicitBudgetGb,
    }));
    // Boxes ticked by hand stay ticked, and the pick stays the person's own (nothing changes under
    // them); a language they don't cover says so. Without hand ticks, a language edit takes a preset as before.
    if (!manualChoice.current) setMode((current) => isPreset(current) ? current : 'standard');
  };
  const choosePreset = (next: Preset) => {
    setTouched(true);
    manualChoice.current = false;
    setMode(next);
  };
  const toggleBox = (id: string) => {
    if (!answer) return;
    setTouched(true);
    const wasManual = manualChoice.current;
    manualChoice.current = true;
    setMine((current) => {
      const picked = wasManual ? current : answer.picked;
      return picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
    });
    setMode('mine');
  };

  /** On a fresh install the pick becomes Voice settings' box (there is nothing else yet); run again, setup only installs
   *  and removes, and never switches the box in use (a removed one falls back as Remove says). The languages are kept for
   *  next time, once the person changed something. Setup never writes a chat's language or voice, nor "All chats":
   *  those live in the chat's own picker and Voice settings. */
  const saved = useRef<string | null>(null);
  const [languageError, setLanguageError] = useState<string | null>(null);
  const questionKey = JSON.stringify([needKey, niceKey, level, budgetGb, mode, mineKey, readings, memoryGb ?? null]);
  const currentPlan = !!answer && (answer.explicitBudgetGb ?? null) === budgetGb && mode === answer.mode
    && answered.current === questionKey
    && (needKey === null || (needKey === answer.need.join(',') && niceKey === answer.nice.join(',')));
  const live = !!plan && (plan.fresh || touched) && currentPlan;
  useEffect(() => {
    if (!open || !answer || !live || choices) return; // alpha saves only as an app is pressed (keepVoice)
    const { pipeline } = answer.choice;
    if (plan?.fresh && pipeline && pipeline !== pipelineRef.current) prefs.setSpeechPipeline(pipeline);
    const key = JSON.stringify([answer.need, answer.nice, answer.level, answer.explicitBudgetGb, manualChoice.current ? answer.picked : null]);
    if (key === saved.current) return;
    saved.current = key;
    setLanguageError(null);
    saveLanguages({ need: answer.need, nice: answer.nice, level: answer.level, budgetGb: answer.explicitBudgetGb ?? undefined, models: manualChoice.current ? answer.picked : undefined }, fetcher)
      .catch((failed) => setLanguageError(failed instanceof Error ? failed.message : String(failed)));
  }, [open, answer, live, fetcher]); // eslint-disable-line react-hooks/exhaustive-deps -- prefs' setter is stable

  // ── 2 · the apps, from the engine, every second while open (and while an app the user asked for installs) ──
  const [homes, setHomes] = useState<readonly Home[] | null>(null);
  /** Page two's other apps (not on this machine), and the ones the user selected: nothing installs before Continue. */
  const [offers, setOffers] = useState<readonly AppDownload[]>([]);
  const [picks, setPicks] = useState<ReadonlySet<string>>(() => new Set());
  /** The apps whose download Continue started, as the downloads list names them, and a start the engine refused. */
  const [requested, setRequested] = useState<ReadonlyMap<string, AppDownload>>(() => new Map());
  const [appErrors, setAppErrors] = useState<Readonly<Record<string, string>>>({});
  /** An app's press that failed, whole: the sentence, the short one for its tile, and the request for Copy. */
  const [pressFailures, setPressFailures] = useState<Readonly<Record<string, Failure>>>({});
  const pressFailed = (id: string, name: string, failed: unknown): string => {
    const failure = appFailure(name, failed);
    setPressFailures((was) => ({ ...was, [id]: failure }));
    return failure.error;
  };
  const startApps = (ids: readonly string[]) => {
    for (const id of ids) {
      setAppErrors(({ [id]: _gone, ...rest }) => rest);
      void downloadApp(id, fetcher).then(async () => setHomes((await fetchHomes(fetcher)).homes))
        .catch((failed) => { const said = pressFailed(id, offers.find((app) => app.id === id)?.name ?? id, failed); setAppErrors((was) => ({ ...was, [id]: said })); });
    }
  };

  // Only page one approval starts or updates the reviewed installation.
  const started = useRef<Set<string>>(new Set());
  const [startErrors, setStartErrors] = useState<Record<string, Failure>>({});
  const proposed = answer?.installation?.ids ?? answer?.choice.downloads ?? [];
  const [wanted, setWanted] = useState<readonly string[]>([]);
  const [installationBoxes, setInstallationBoxes] = useState<ReturnType<typeof pickedBoxes>>([]);
  /** Starts what the page shows to download (the button's press is the consent). */
  const startInstallation = (plan: ChooserAnswer | null = answer) => {
    const ids = plan?.installation?.ids ?? plan?.choice.downloads ?? [];
    setInstallationBoxes(ids.map((id) => {
      const row = plan?.installation?.rows.find((item) => item.id === id);
      const option = plan?.options.find((item) => item.id === id);
      return { id, label: row?.label ?? option?.label ?? id, kind: option?.kind ?? 'core',
        sizeGb: row ? row.bytes / 1e9 : option?.downloadGb ?? 0, installed: false };
    }));
    setWanted([...ids]);
  };
  const approveInstallation = () => {
    if (!currentPlan || answer?.installation?.error) return;
    startInstallation();
    arrivedAt.current = Date.now();
    setStep(1);
  };
  useEffect(() => {
    let obsolete = false;
    const apply = async () => {
      for (const id of [...started.current]) {
        if (wanted.includes(id)) continue;
        started.current.delete(id);
        await cancelDownload(id, fetcher).catch(() => undefined);
        if (obsolete) return;
      }
      for (const id of wanted) {
        if (started.current.has(id)) continue;
        started.current.add(id);
        setStartErrors((was) => { const { [id]: _gone, ...rest } = was; return rest; });
        try {
          await startDownload(id, fetcher);
        } catch (failed) {
          started.current.delete(id);
          setStartErrors((was) => ({ ...was, [id]: pressFailure(failed) }));
          return;
        }
        if (obsolete) return;
      }
    };
    void apply();
    return () => { obsolete = true; };
  }, [wanted, fetcher]);
  // The pill lists the engine's whole queue (the first launch's boxes too), in the order it arrives; a start the engine
  // refused is a failed row of its own.
  const { rows: queue, retry: retryQueued } = useDownloads({ fetcher });
  const downloads: readonly Download[] = useMemo(() => [
    ...queue,
    ...appInstalls(requested, homes ?? [], appErrors),
    ...Object.entries(startErrors).filter(([id]) => !queue.some((row) => row.id === id)).map(([id, failure]): Download => {
      const box = installationBoxes.find((item) => item.id === id);
      return { id, label: box?.label ?? id, state: 'failed', bytesDone: 0, bytesTotal: Math.round((box?.sizeGb ?? 0) * 1e9), ...failure };
    }),
  ], [queue, startErrors, installationBoxes, requested, homes, appErrors]);
  const retryDownload = useCallback((id: string) => {
    if (id.startsWith(APP_ROW)) { startApps([id.slice(APP_ROW.length)]); return; }
    setStartErrors(({ [id]: _gone, ...rest }) => rest);
    void retryQueued(id);
  }, [retryQueued]); // eslint-disable-line react-hooks/exhaustive-deps -- startApps reads the latest state
  const readyIds = downloads.filter((row) => row.state === 'ready' && row.kind !== 'app').map((row) => row.id).sort().join(',');
  useEffect(() => {
    if (readyIds) setReadings((n) => n + 1);
  }, [readyIds]);

  const refused = useMemo(() => Object.fromEntries(Object.entries(startErrors).map(([id, failure]) => [id, failure.error])), [startErrors]);
  useVoiceReadyFeed(prefs.speechPipeline, { fetcher, refused });
  const voiceIs = useVoiceReady();
  const news = useVoiceNews();
  const downloadPanel = <DownloadsPill rows={downloads} voice={voiceIs} setup={open} onRetry={retryDownload} />;

  // ── the recorded welcome, for the first language needed, where a clip exists ──
  const first = answer?.languages.find((row) => row.id === answer.need[0]);
  const clip = choices ? undefined : clipFor(first ? { group: first.id, code: first.code } : undefined);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!open || !clip || typeof Audio === 'undefined') return;
    const sound = new Audio(clip);
    audio.current = sound;
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    sound.addEventListener('play', on);
    sound.addEventListener('pause', off);
    sound.addEventListener('ended', off);
    sound.play().catch(off); // the window may not let it play before a click: its button plays it
    return () => {
      sound.pause();
      sound.removeEventListener('play', on);
      sound.removeEventListener('pause', off);
      sound.removeEventListener('ended', off);
      audio.current = null;
      setPlaying(false);
    };
  }, [open, clip]);
  const toggleVoice = useCallback(() => {
    const sound = audio.current;
    if (!sound) return;
    if (sound.paused) void sound.play().catch(() => setPlaying(false));
    else sound.pause();
  }, []);

  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null);
  const [connecting, setConnecting] = useState<ReadonlySet<string>>(() => new Set());
  const [connectErrors, setConnectErrors] = useState<Record<string, string>>({});
  /** Page two: the app the engine puts forward (first in its group), and the app whose sign-in the person is finishing in
   *  the app itself (the main line says so; Fire connects it by itself once it sees them signed in). */
  const [recommended, setRecommended] = useState<string | null>(null);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  /** Alpha: the apps whose button was pressed, until each has connected (or failed). */
  const [pressed, setPressed] = useState<ReadonlySet<string>>(() => new Set());
  const pending = [...requested.keys()].some((id) => installState(id, homes ?? [], appErrors) !== 'ready');
  const followingHomes = open || pending;
  // The engine's homes as they change, read afresh (a rescan) when setup opens or moves to another step; an app still
  // installing, or stopped, when setup closes keeps its row in the downloads list following the engine until it is through.
  useEffect(() => {
    if (!followingHomes) return;
    const off = watchHomes((next) => {
      setHomes(next.homes);
      setOffers(next.downloads ?? []);
      setRecommended(next.recommended ?? null);
      setTicked((was) => was ?? new Set(next.homes.filter((h) => h.state === 'available' && (!h.action || h.action === 'connect')).map((h) => h.id)));
    }, fetcher, open);
    // Vendor installations made outside Fire have no progress feed: the user comes back from the Terminal or the maker's
    // page, and the app is looked for then; the slow round is for a window that never lost the keys.
    const back = () => void refreshHomes(fetcher, true).catch(() => {}); // the feed shows its own failures
    if (open) window.addEventListener('focus', back);
    const discover = open ? setInterval(() => {
      if (!document.hidden) void refreshHomes(fetcher);
    }, 120_000) : undefined;
    (discover as unknown as { unref?: () => void } | undefined)?.unref?.();
    return () => { off(); clearInterval(discover); window.removeEventListener('focus', back); };
  }, [followingHomes, open, step, fetcher]);
  // Orca's own install line gives way to its row among the other apps.
  const shownHomes = (homes ?? []).filter((h) => !(h.id === 'orca' && h.action === 'install' && offers.some((o) => o.id === 'orca')));
  const rows = appRows(shownHomes, connecting, connectErrors, pressFailures);
  const activeActions = useRef(new Set<string>());
  const runAction = async (id: string, secondary = false) => {
    const row = rows.find((item) => item.id === id);
    const action = secondary ? row?.secondaryAction : row?.action;
    if (!action || activeActions.current.has(id) || Date.now() - arrivedAt.current < ARRIVAL_GUARD_MS) return;
    activeActions.current.add(id);
    if (FINISHED_IN_APP.has(action)) setWaitingFor(id);
    setConnectErrors((was) => ({ ...was, [id]: '' }));
    try {
      await actOnHome(id, action, fetcher);
      setHomes((await fetchHomes(fetcher)).homes);
    } catch (error) {
      const said = pressFailed(id, row?.name ?? id, error);
      setConnectErrors((was) => ({ ...was, [id]: said }));
    } finally {
      activeActions.current.delete(id);
    }
  };
  const pick = (id: string) => setPicks((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const toggle = (id: string) => setTicked((was) => {
    const next = new Set(was ?? []);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  /** Connects apps on this machine in one click each (asking is consent); each row then says where it stands. */
  const connectApps = (picked: readonly AppRow[]) => {
    setConnecting((was) => new Set([...was, ...picked.map((row) => row.id)]));
    setConnectErrors((was) => ({ ...was, ...Object.fromEntries(picked.map((row) => [row.id, ''])) }));
    for (const row of picked) {
      void engineRequest(`Connecting ${row.name ?? row.id}`, fetcher, `/api/homes/${encodeURIComponent(row.id)}/connect`, { method: 'POST' }, { needsOk: true }).catch((failed) => { const said = pressFailed(row.id, row.name ?? row.id, failed); setConnectErrors((was) => ({ ...was, [row.id]: said })); });
    }
  };

  /** The presses the engine is still at work on. */
  const asking = useRef(new Map<string, object>());
  /** Alpha's one press (POST /api/first-run/start): these voices start, and this app connects, and no other. Nothing is
   *  sent, written or downloaded before it. */
  const startSetup = async (row: AppRow, boxes?: readonly string[]) => {
    setConnecting((was) => new Set([...was, row.id]));
    for (const id of boxes ?? []) started.current.add(id);
    const path = '/api/first-run/start';
    const label = `Connecting ${row.name ?? row.id}`;
    const press = {};
    asking.current.set(row.id, press);
    try {
      const response = await engineFetch(label, fetcher, path, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fire-Action': '1' }, body: JSON.stringify({ home: row.id, boxes: boxes?.length ? boxes : undefined, languageAddOn: voice.addOn?.ticked }) });
      const body = await response.json().catch(() => null) as { home?: unknown; boxes?: { id: string; error?: string }[] } | null;
      for (const box of body?.boxes ?? []) {
        if (!box.error) continue;
        started.current.delete(box.id);
        setStartErrors((was) => ({ ...was, [box.id]: pressFailure(new RequestError(box.error!, 409, box.error!)) }));
      }
      if (!response.ok) throw await failedRequest(label, requestLine('POST', path), response, body?.home ?? body);
    } catch (failed) {
      const said = pressFailed(row.id, row.name ?? row.id, failed);
      setConnectErrors((was) => ({ ...was, [row.id]: said }));
    } finally {
      if (asking.current.get(row.id) === press) asking.current.delete(row.id);
    }
  };

  /** Alpha: the add-on as the engine was last told it (turnAddOn), so it is told once. */
  const turnedAddOn = useRef<boolean | null>(null);
  // ── closing: for now, or done ──
  const agent = agentApp(rows, connecting);
  const close = useCallback(() => {
    closeSetup();
    forgetAddressFlag();
    onClose?.();
  }, [onClose]);
  const finish = useCallback(() => {
    finished.current = true;
    setTicked(null);
    setPicks(new Set());
    setConnecting(new Set());
    setConnectErrors({});
    setWaitingFor(null);
    setPressed(new Set());
    turnedAddOn.current = null;
    close();
  }, [close]);
  // ── moving: forward and back, the same from the buttons, the keys and the panel's edges ──
  const arrivedAt = useRef(0);
  /** What page two's button connects: the apps on this machine, ticked, not connected yet. */
  const toConnect = () => rows.filter((row) => row.offered && !row.connected && !row.action
    && ticked?.has(row.id));
  /** What page two's button downloads: the other apps the user selected. */
  const toDownload = () => offers.filter((app) => picks.has(app.id));
  /** Forward from the keys and the edges: page one to two; on page two, done only when nothing is left to
   *  connect. Connecting an app is the button's alone (a real action: never a key, an edge or a carried-over press). */
  const forward = useCallback(() => {
    // Alpha has one page, and only an app's own button does anything there.
    if (choices) return;
    // Over the allowance is advice, never a stop; downloads wait for Continue's own press.
    if (!plan || (step === 0 && (!currentPlan || answer?.installation?.error || proposed.length > 0))) return;
    if (step === 0) { arrivedAt.current = Date.now(); setStep(1); return; }
    if (Date.now() - arrivedAt.current < ARRIVAL_GUARD_MS || toConnect().length || toDownload().length) return;
    finish();
  }, [plan, answer, currentPlan, proposed.length, step, rows, ticked, picks, offers, finish, choices]); // eslint-disable-line react-hooks/exhaustive-deps -- toConnect reads the latest rows
  /** Page two's Continue: what is ticked connects (asking is consent); the page stays open for another app. */
  const continueSetup = () => {
    const picked = toConnect();
    const downloading = toDownload();
    if (picked.length) connectApps(picked);
    if (downloading.length) {
      // The press is the consent: each selected app's installer starts now, its progress in the downloads list.
      setRequested((was) => new Map([...was, ...downloading.map((app) => [app.id, app] as const)]));
      startApps(downloading.map((app) => app.id));
      setPicks(new Set());
    }
  };
  /** Alpha's Get: the press is the consent; that app's installer starts now, its progress in the downloads list, and
   *  it joins the apps found when through. */
  const getApp = (id: string) => {
    const app = offers.find((item) => item.id === id);
    if (!app || (requested.has(id) && !appErrors[id])) return;
    setRequested((was) => new Map([...was, [id, app] as const]));
    setPressed((was) => new Set([...was, id]));
    startApps([id]);
  };
  /** Alpha: the voice and its languages are kept for next time, and nothing else of them. */
  const keepVoice = () => {
    const pick = voice.answer;
    if (!pick) return;
    setLanguageError(null);
    saveLanguages({ need: pick.need, nice: pick.nice, level: pick.level, budgetGb: pick.explicitBudgetGb ?? undefined, models: pick.picked, languageAddOn: voice.addOn?.ticked }, fetcher)
      .catch((failed) => setLanguageError(failed instanceof Error ? failed.message : String(failed)));
  };
  /** Alpha: the voice picked becomes Fire's, and what it still misses downloads: the boxes that start now. The voice in
   *  use stays, unless the person picked another here. */
  const takeVoice = (): string[] => {
    const pick = voice.answer;
    if (!pick) return [];
    keepVoice();
    const { pipeline } = pick.choice;
    const inUse = !plan?.fresh && !voice.byPerson && pick.options.some((option) => option.installed && option.kind === 'voice' && pipelineRef.current?.startsWith(`${option.id}_`));
    if (pipeline && !inUse && pipeline !== pipelineRef.current) prefs.setSpeechPipeline(pipeline);
    const boxes = pick.installation?.error ? [] : pick.installation?.ids ?? pick.choice.downloads;
    const missing = boxes.filter((box) => !started.current.has(box));
    if (missing.length) startInstallation(pick);
    // What an earlier press started stays only while the voice picked uses it.
    setWanted([...new Set([...[...started.current].filter((box) => pick.picked.includes(box)), ...boxes])]);
    return missing;
  };
  /** Alpha: the add-on's languages as the page has them, with the voice that comes. (An app's press says it in
   *  the press.) */
  const turnAddOn = () => {
    const on = voice.addOn?.ticked;
    if (on === undefined || on === turnedAddOn.current) return;
    turnedAddOn.current = on;
    turnLanguageAddOn(on, fetcher).catch((failed) => {
      turnedAddOn.current = null;
      setLanguageError(failed instanceof Error ? failed.message : String(failed));
    });
  };
  /** Alpha's Connect, on an app's own button: the app connects and the voice downloads, in the engine's one press. */
  const pressApp = (id: string) => {
    const row = rows.find((item) => item.id === id);
    if (!row || !voice.answer) return;
    stepsOpen.current.delete(id);
    setConnectErrors((was) => ({ ...was, [id]: '' }));
    setPressed((was) => new Set([...was, id]));
    turnedAddOn.current = voice.addOn?.ticked ?? null;
    void startSetup(row, takeVoice());
  };
  /** Alpha's step on a row (its sign-in): pressed as Connect is, and the app connects once the step is done. */
  const pressStep = (id: string) => {
    setPressed((was) => new Set([...was, id]));
    void runAction(id);
  };
  // Alpha: a pressed app has connected: its row says so, and the voice comes with it (an app whose sign-in or install
  // came first starts it here). A step it asked for that is done connects it, once; a failure is on its row, and its
  // button is the person's again. One that says nothing for a minute after the engine's answer to the press says it hasn't
  // connected; until that answer the engine is still at work on it (Codex can take minutes to index many chats).
  const stepsOpen = useRef(new Set<string>());
  const waits = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const homesNow = useRef(homes);
  homesNow.current = homes;
  useEffect(() => {
    const following = open && choices ? rows.filter((row) => pressed.has(row.id)) : [];
    const waiting = new Set<string>();
    const through: string[] = [];
    for (const row of following) {
      if (row.connected || row.error) { through.push(row.id); if (row.connected) { turnAddOn(); takeVoice(); } continue; }
      if (row.action && row.action !== 'joining') { if (actionLabel(row.action, row.name)) stepsOpen.current.add(row.id); continue; }
      if (!row.action && stepsOpen.current.delete(row.id)) void startSetup(row, takeVoice());
      if (asking.current.has(row.id)) continue;
      waiting.add(row.id);
      if (!waits.current.has(row.id)) waits.current.set(row.id, setTimeout(() => {
        waits.current.delete(row.id);
        // The engine may know why: its reason then, never only that the minute is over.
        const why = homesNow.current?.find((home) => home.id === row.id && (home.state !== 'starting' || home.cause))?.reason;
        setConnectErrors((was) => ({ ...was, [row.id]: why || PLAIN_COPY.timedOut(row.name ?? row.id) }));
      }, CONNECT_WAIT_MS));
    }
    for (const [id, timer] of waits.current) if (!waiting.has(id)) { clearTimeout(timer); waits.current.delete(id); }
    if (through.length) setPressed((was) => new Set([...was].filter((id) => !through.includes(id))));
  }); // every render: the rows change with each poll
  useEffect(() => () => { for (const timer of waits.current.values()) clearTimeout(timer); }, []);
  const pressContinue = useCallback(() => {
    if (Date.now() - arrivedAt.current < ARRIVAL_GUARD_MS) return;
    continueSetup();
  }, [rows, ticked, picks, offers]); // eslint-disable-line react-hooks/exhaustive-deps -- continueSetup reads the latest rows
  // The person pressed an app's sign-in, which they finish in the app itself: once the engine sees them signed in (it
  // looks every second or two meanwhile), that app connects.
  useEffect(() => {
    if (!open || !waitingFor || step !== 1) return;
    const row = rows.find((item) => item.id === waitingFor);
    if (!row || row.error || row.action) return;
    setWaitingFor(null);
    if (!row.connected) connectApps([row]);
  }, [open, step, waitingFor, rows]); // eslint-disable-line react-hooks/exhaustive-deps -- connectApps is the render's own
  const back = useCallback(() => setStep((at) => Math.max(0, at - 1)), []);
  /** "Set up later", Escape, a press outside a touch sheet. Alpha keeps the voice on the page, so setup doesn't open by itself again;
   *  an app still connecting goes on, and its row says so next time. */
  const leave = useRef(() => {});
  leave.current = () => { if (choices) { keepVoice(); setPressed(new Set()); } close(); };
  const leaving = useCallback(() => leave.current(), []);
  const later = alwaysOpen ? undefined : leaving;
  /** Alpha's Done: a voice the person picked after connecting is the one that comes. */
  const done = () => { if (voice.byPerson) { turnAddOn(); takeVoice(); } else keepVoice(); finish(); };
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      if (desktopWindows() && (event.target as Element)?.closest?.('.se-interactive-surface__move, .se-interactive-surface__resize')) return;
      if (document.documentElement?.hasAttribute?.('data-fr-selecting')) return;
      if (document.documentElement?.hasAttribute?.('data-fr-confirming')) return; // a Remove's consent has the keys
      const move = keyMove(event.key, event.target as HTMLElement | null);
      if (choices && move !== 'close') return; // one page: the arrows and Return are its controls' (the themes, the handles)
      if (!move || (move === 'close' && !later) || (move === 'back' && step === 0)) return;
      event.preventDefault();
      event.stopPropagation();
      if (move === 'close') later?.();
      else if (move === 'back') back();
      else forward();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, step, forward, back, later, choices]);
  // The panel takes the keys' focus when it opens and at each step, so Return and the arrows move it.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const timer = setTimeout(() => {
      const panel = document.querySelector?.('.fr-panel') as HTMLElement | null;
      if (panel && !panel.contains(document.activeElement)) panel.focus?.({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [open, step, plan !== null]); // eslint-disable-line react-hooks/exhaustive-deps -- once the plan draws

  const voiceSettings = <RunSetupInVoiceSettings onRun={openSetup} />;
  // Outside setup the pill stays while something is on its way, an app the user asked for failed to install (its Try again
  // is there), or the voice waited for stopped or has just become ready; the list lives on in Voice settings.
  if (!open) return <>{voiceSettings}{news || downloads.some((row) => (row.state !== 'ready' && row.state !== 'failed')
    || (row.kind === 'app' && row.state === 'failed')) ? downloadPanel : null}</>;

  const nav = (at: number, next: () => void, onForward?: () => void): FrameNav => ({
    step: at, steps: STEPS, onNext: next, onBack: at > 0 ? back : undefined, onLater: later, onForward,
  });
  const appCue = connectionCue(agent);
  const look: SetupAppearance = {
    themes: pickerThemes(manifest.themeCatalog),
    current: appearance.themeId, onTheme: appearance.setTheme,
    modes: manifest.appearanceProjection.modes.map((m) => ({ id: m.id, label: (m as { label?: string }).label ?? m.id })),
    mode: appearance.mode, onMode: appearance.setMode,
  };
  let frame;
  const plain = !plan || plan.edition === 'alpha';
  if (plain && (!voice.answer || homes === null)) {
    const failed = planError ?? chooserError ?? voice.error;
    frame = (
      <FirstRunPanel plain title={PLAIN_COPY.title} onClose={later} band={<SetupLine onCopied={followHere} />} actions={<>
        <Later onLater={later} />
        {failed && <button type="button" className="fm-overlay-control fm-overlay-control--row" onClick={() => {
          setPlanError(null);
          setChooserError(null);
          voice.retry();
          setRetry((attempt) => attempt + 1);
        }}>{PLAIN_COPY.again}</button>}
      </>}>
        <p className="fr-line" role={failed ? 'alert' : 'status'}>{failed ? setupFailed(failed) : PLAIN_COPY.looking}</p>
      </FirstRunPanel>
    );
  } else if (plain) {
    frame = (
      <PlainSetup apps={rows} downloads={offers} errors={appErrors} failures={pressFailures}
        getting={new Set([...requested.keys()].filter((id) => !appErrors[id]))} pressed={followed?.state === 'going' && followed.app ? new Set([...pressed, followed.app.id]) : pressed}
        voices={voice.rows} voice={voice.picked} languages={voice.languages} addOn={voice.addOn} onAddOn={voice.tick}
        onCopied={followHere}
        machine={voice.answer ? { mac: voice.answer.mac, peakGb: voice.answer.choice.peakGb, comfortable: (voice.answer.runs ?? 'well') === 'well' } : undefined}
        answer={voice.answer} appearance={look}
        voiceError={voice.answer?.installation?.error} saveError={languageError}
        onPress={pressApp} onAction={pressStep} onGet={getApp} onVoice={voice.pick} onLater={later} onDone={alwaysOpen ? undefined : done} />
    );
  } else if (step === 0 && !answer) {
    const failed = planError ?? chooserError;
    frame = (
      <FirstRunPanel title={COPY.welcome} line={COPY.tagline} step={0} steps={STEPS} onClose={later}
        actions={<>
          <Later onLater={later} />
          {failed && <Next label="Try again" onNext={() => {
            setPlanError(null);
            setChooserError(null);
            setRetry((attempt) => attempt + 1);
          }} />}
        </>}>
        <p className="fr-setup-status" role={failed ? 'alert' : 'status'}>
          {failed ? setupFailed(failed) : 'Checking this computer…'}
        </p>
      </FirstRunPanel>
    );
  } else if (step === 0 && answer) {
    frame = (
      <SettleFrame advice={withHeld(answer, availability?.forAnswer === answer ? availability.advice : undefined)}
        checking={!!answer && availability?.forAnswer !== answer} mac={plan.mac} answer={answer} error={chooserError ?? languageError}
        voice={clip && <WelcomeVoice playing={playing} onToggle={toggleVoice} />}
        selected={settled ? [...settled.need, ...settled.nice] : undefined} onSelect={select} onToggle={toggleBox}
        onRemove={async (id) => { await removeBox(id, fetcher); setReadings((n) => n + 1); }}
        draftModels={mode === 'mine' && manualChoice.current && !currentPlan ? mine : undefined}
        allowance={budgetGb ?? answer.budgetGb} onBudget={(value) => {
          // The allowance never selects anything: it only drops what no longer fits. The mode stays.
          setTouched(true);
          setSettled((was) => ({ need: was?.need ?? [...answer.need], nice: was?.nice ?? [...answer.nice], level: answer.level, budgetGb: value }));
        }} pending={!currentPlan} onRetry={chooserError && !currentPlan ? () => setChooserAttempt((n) => n + 1) : undefined}
        onPreset={choosePreset}
        nav={nav(0, approveInstallation, forward)} />
    );
  } else if (step === 1) {
    frame = (
      <AppsFrame downloads={offers} picks={picks} onPick={pick} apps={rows} recommended={recommended} waiting={waitingFor}
        // The main line: the app being signed in to, else the agent, else the app Fire puts forward, else one ticked.
        agent={rows.find((row) => row.id === waitingFor) ?? agent ?? rows.find((row) => row.id === recommended && !row.error)
          ?? rows.find((row) => row.offered && !row.connected && !row.action && ticked?.has(row.id)) ?? null} ticked={ticked ?? new Set()} onToggle={toggle} onAction={runAction} onConnect={pressContinue}
        loading={homes === null} permissions={permissions} cues={appCue ? [appCue] : undefined}
        appearance={look} nav={nav(1, forward)} />
    );
  }
  return (
    <>
      {voiceSettings}
      <FirstRunOverlay windowKind="setup" onOutside={later} downloads={downloadPanel}>{plain && !desktopWindows() ? <SetupSurface label={PLAIN_COPY.title}>{frame}</SetupSurface> : frame}</FirstRunOverlay>
    </>
  );
}
