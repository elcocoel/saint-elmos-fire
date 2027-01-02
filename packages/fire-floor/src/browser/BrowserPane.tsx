// Fire (new): a chat's browser page in its tab. The page runs in the engine's own browser (fire_engine/browser): this draws
// its picture and sends the person's mouse, finger and keys, so the person and the agent are on one and the same page.
//   - The row over it is Orca's: back, forward, reload (stop while it loads), the address, the pointing button and the menu.
//   - A question of the page's stands over the page (PageQuestion.tsx); only leaving a page that holds work is asked at the address.
//   - Pointing, as Orca's: the thing under the mouse or the finger is outlined; a press puts it in the chat's message box
//     (pointed.ts). Once, then the mouse is the page's again; with Shift, ⌘ or Ctrl the person goes on. Escape leaves it.
//   - Keys come through a field nobody sees, which stands at the page's own caret, so an input method (Japanese, Chinese)
//     shows its list there.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, ArrowLeft, ArrowRight, CursorClick, DotsThree, Globe, X } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { frameLatest } from '@elmo/ui/frame-latest';
import { openLink } from '@elmo/ui/open-link';
import { convertImageBlobToPng } from '@elmo/ui/orca/lib/image-blob-png';
import { paste as pasteInto } from '@elmo/ui/paste';
import { PopupMenu, type PopupMenuItem } from '@elmo/ui/PopupMenu';
import { Tooltip } from '@elmo/ui/Tooltip';
import PdfFind from '@elmo/files/orca/components/editor/PdfFind';
import { ok } from '@elmo/surface/command-kit';
import { useScopedCommands } from '@elmo/surface/keys';
import { hasOsFileDragTypes } from '@elmo/composer-voice/orca/lib/os-file-drop-cancellation-guard';
import '@elmo/files/files.css';
import { agentAtWork } from './agent-at-work';
import { BrowserImport } from './BrowserImport';
import { hearWanted, openedByHand, saveBrowserPage } from './browser-tabs';
import { ProgressCue } from '@elmo/first-run/FirstRunPanel';
import '@elmo/first-run/first-run.css';
import { buttonOf, carried, heldKeys, placeOn, readKey, stepZoom, turnOf, type Held } from './hands';
import { projector, videoKinds } from './film';
import { openLine, type Box, type Heard, type Instead, type Line, type Size } from './line';
import { PageQuestion, type Answer, type Asked } from './PageQuestion';
import type { Pointed } from './pointed';
import '@elmo/side-pane/terminal-pane.css';
import './browser-pane.css';

/** While the pane is being dragged its next size goes once a picture of this one is there, or after so long. */
const RESIZED_MS = 300;
const CARET_PAUSE_MS = 80;
/** Once the page has moved under a mouse that stands still, what it points at is asked again. */
const POINT_AGAIN_MS = 100;
/** A press of a finger that moved less is a tap. */
const TAP_PX = 8;

const zooms = new Map<string, number>(); // each chat's page, while the window lives

/** An address without its kind, as a name. */
const bare = (url: string) => url.replace(/^[a-z]+:\/\//, '');

type Facts = Extract<Heard, { t: 'page' }>;
type Day = Extract<Heard, { t: 'day' }>;
type Listed = Extract<Heard, { t: 'list' }>;
type Menu = Extract<Heard, { t: 'menu' }> & { point: { x: number; y: number } };
const NOTHING: Facts = { t: 'page', url: '', title: '', back: false, forward: false, loading: false };

type Copied = { text: string; html: string };
/** On the person's clipboard. What is copied may still be on its way: a clipboard is open only during the press itself. */
function putCopied(taken: Promise<Copied>) {
  const part = (type: string, of: keyof Copied) => taken.then((what) => new Blob([what[of]], { type }));
  void navigator.clipboard.write([new ClipboardItem({ 'text/plain': part('text/plain', 'text'), 'text/html': part('text/html', 'html') })]).catch(() => {});
}
/** How long after a press a page's own Copy may still answer it. */
const COPY_MS = 3000;

export default function BrowserPane({ chat, working, onPoint }: { chat: string; working: boolean; onPoint: (chat: string, pointed: Pointed) => void }) {
  const pane = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const calendar = useRef<HTMLInputElement>(null);
  const offered = useRef<((what: Copied) => void) | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const pressed = useRef(false);
  const more = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const line = useRef<Line>();
  const resized = useRef(() => {});
  const agent = useRef<ReturnType<typeof agentAtWork>>();
  const [facts, setFacts] = useState<Facts>(NOTHING);
  const [typed, setTyped] = useState<string | null>(null); // the address while the person changes it
  const [pointing, setPointing] = useState(false);
  const [outline, setOutline] = useState<Box | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [listed, setListed] = useState<Listed | null>(null);
  const [day, setDay] = useState<Day | null>(null);
  const [finding, setFinding] = useState(false);
  const [menu, setMenu] = useState(false);
  const [pageMenu, setPageMenu] = useState<Menu | null>(null);
  const lastPress = useRef<{ x: number; y: number } | null>(null); // null: a key was the last
  const [importing, setImporting] = useState(false);
  const [state, setState] = useState<'fetching' | 'failed' | null>(null);
  const [percent, setPercent] = useState(0);
  const [instead, setInstead] = useState<Instead | null>(null);
  const [attempt, setAttempt] = useState(0);
  const files = useRef<{ id: string; many: boolean } | null>(null);
  const copies = useRef(new Map<number, (what: { text: string; html: string } | null) => void>());
  const count = useRef(0);
  const goesOn = useRef(0); // the press after which the person goes on pointing
  const live = useRef({ pointing, onPoint, zoom: zooms.get(chat) ?? 1 });
  live.current.pointing = pointing;
  live.current.onPoint = onPoint;

  const say = useCallback((what: Record<string, unknown>) => line.current?.say(what), []);
  /** An address for the page. On an empty one it shows at once: the page itself may still be far off. */
  const go = useCallback((to: string) => { say({ t: 'go', to }); setFacts((was) => (was.url ? was : { ...was, url: to })); }, [say]);
  // Fire's own find bar, over the page: the bar speaks pdf.js's events, so this answers them.
  const finder = useRef(useMemo(() => {
    const hears = new Set<(what: { matchesCount: { current: number; total: number } }) => void>();
    const self = {
      asked: 0,
      on: (type: string, hear: Parameters<typeof hears.add>[0]) => { if (type === 'updatefindmatchescount') hears.add(hear); },
      off: (_type: string, hear: Parameters<typeof hears.add>[0]) => { hears.delete(hear); },
      dispatch: (type: string, what: { type?: string; query?: string; findPrevious?: boolean }) => {
        const by = what.type !== 'again' ? 0 : what.findPrevious ? -1 : 1;
        line.current?.say({ t: 'find', text: type === 'find' ? what.query ?? '' : '', by, n: ++self.asked });
      },
      say: ({ now, total }: { now: number; total: number }) => { for (const hear of hears) hear({ matchesCount: { current: now, total } }); },
    };
    return self;
  }, []));
  const closeFind = useCallback(() => {
    setFinding(false);
    field.current?.focus({ preventScroll: true });
  }, []);
  const openFind = () => {
    setFinding(true);
    pane.current?.querySelector<HTMLInputElement>('.fm-file-find input')?.select();
  };
  useScopedCommands('browser page', pane, { 'editor.find': { description: 'Open the file’s find bar (Find in File).', run: () => {
    openFind();
    return ok({ said: 'The find bar is open.' });
  } } });

  const size = useCallback((): Size => {
    const box = view.current!.getBoundingClientRect();
    return { w: Math.round(box.width), h: Math.round(box.height), dots: window.devicePixelRatio || 1, zoom: live.current.zoom };
  }, []);

  // ── the line, and what comes over it ──
  useEffect(() => {
    let current: Line | undefined;
    let left = false;
    const film = projector({
      draw: (drawn, dots) => {
        const at = canvas.current;
        if (!at) return;
        const { displayWidth: width, displayHeight: height } = drawn;
        if (at.width !== width || at.height !== height) {
          at.width = width;
          at.height = height;
          // the picture keeps its own size while the pane is being dragged: a page is never stretched
          resized.current();
          at.style.width = `${width / dots}px`;
          at.style.height = `${height / dots}px`;
        }
        at.getContext('2d', { alpha: false })?.drawImage(drawn, 0, 0);
        setState(null);
      },
      say: (what) => current?.say(what),
    });
    const look = () => current?.say({ t: 'look', away: document.hidden });
    const heard = (what: Heard) => {
      switch (what.t) {
        case 'page':
          setFacts((was) => (what.url || what.back ? what : { ...what, url: was.url })); // a page that only begins has none of its own
          saveBrowserPage(chat, { title: what.title || bare(what.url), loading: what.loading });
          if (what.loading) setOutline(null);
          break;
        case 'at':
          if (what.n === count.current && live.current.pointing) setOutline(what.box);
          break;
        case 'picked':
          if (what.name === undefined) break; // nothing there: the person is still pointing
          if (what.n !== goesOn.current) { setPointing(false); setOutline(null); }
          live.current.onPoint(chat, { ...what, more: what.n === goesOn.current });
          break;
        case 'caret':
          if (what.box && field.current && canvas.current) {
            field.current.style.left = `${what.box.x * canvas.current.offsetWidth}px`;
            field.current.style.top = `${what.box.y * canvas.current.offsetHeight}px`;
            field.current.style.height = `${what.box.h * canvas.current.offsetHeight}px`;
          }
          break;
        case 'copied':
          copies.current.get(what.n)?.(what.text || what.html ? { text: what.text ?? '', html: what.html ?? '' } : null);
          copies.current.delete(what.n);
          break;
        case 'clip': (offered.current ?? ((own: Copied) => putCopied(Promise.resolve(own))))(what); break;
        case 'found': if (what.n === finder.current.asked) finder.current.say(what); break;
        case 'day': setDay(what); break;
        case 'cursor': if (canvas.current) canvas.current.style.setProperty('--page-cursor', what.shape); break;
        case 'list': setListed(what); break;
        case 'menu': {
          const caret = field.current!.getBoundingClientRect();
          setPageMenu({ ...what, point: lastPress.current ?? { x: caret.left, y: caret.bottom } });
          break;
        }
        case 'agent': agent.current?.acts(what); saveBrowserPage(chat, { agent: what.on }); break;
        case 'files':
          files.current = what;
          // showPicker, not click(): this runs on the engine's word, and WebKit opens no picker for a click() after the press.
          try { if (picker.current) { picker.current.multiple = what.many; picker.current.showPicker(); } } catch { /* nobody pressed: an agent's click */ }
          break;
        case 'asks': setAsked(what); break;
        case 'answered': setAsked(null); break;
        case 'download': {
          const link = document.createElement('a');
          link.href = `/api/browser/download/${encodeURIComponent(what.id)}`;
          link.download = what.name;
          link.click();
          break;
        }
        case 'fetching': setState('fetching'); setPercent(what.percent); setFacts((was) => (was.url ? was : { ...was, url: what.url })); break;
        case 'failed': setInstead(what.instead ?? null); setState('failed'); break;
        case 'closed': setFacts(NOTHING); saveBrowserPage(chat, { title: '', loading: false }); break;
      }
    };
    let deaf = () => {};
    void videoKinds.then((can) => {
      if (left) return;
      current = line.current = openLine(chat, size(), can, {
        heard, film: film.show,
        open: () => {
          current?.say({ t: 'size', ...size() });
          if (document.hidden) look();
          deaf = hearWanted(chat, go);
        },
      });
    });
    document.addEventListener('visibilitychange', look);
    window.addEventListener('pointerdown', film.pressed, true);
    window.addEventListener('keydown', film.pressed, true);
    return () => {
      left = true;
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('pointerdown', film.pressed, true);
      window.removeEventListener('keydown', film.pressed, true);
      line.current = undefined;
      deaf();
      current?.close();
      film.close();
      saveBrowserPage(chat, { loading: false });
    };
  }, [chat, size, attempt, go]);

  // The agent at work on the page. The engine says it is over some time after its last act; once its answer is given, at once.
  useEffect(() => {
    const drawn = agentAtWork(view.current!, canvas.current!);
    agent.current = drawn;
    return () => { agent.current = undefined; drawn.gone(); };
  }, []);
  const worked = useRef(working);
  useEffect(() => {
    if (worked.current && !working) say({ t: 'rested' });
    worked.current = working;
  }, [working, say]);

  // The page is as wide as the pane, and as sharp as the screen the window is on.
  useEffect(() => {
    let waits: ReturnType<typeof setTimeout> | undefined;
    let sent = '';
    const again = () => {
      if (waits) return;
      const now = size();
      if (JSON.stringify(now) === sent) return;
      sent = JSON.stringify(now);
      say({ t: 'size', ...now });
      waits = setTimeout(resized.current, RESIZED_MS);
    };
    resized.current = () => { clearTimeout(waits); waits = undefined; again(); };
    const watch = new ResizeObserver(again);
    watch.observe(view.current!);
    let screen: MediaQueryList | undefined;
    const follow = () => {
      screen?.removeEventListener('change', follow);
      screen = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      screen.addEventListener('change', follow);
      again();
    };
    follow();
    return () => { clearTimeout(waits); resized.current = () => {}; watch.disconnect(); screen?.removeEventListener('change', follow); };
  }, [say, size]);

  // A new, empty page the person opened: the address is what the person types first.
  const wentOnce = useRef(false);
  useEffect(() => {
    if (wentOnce.current || state) return;
    wentOnce.current = true;
    if (openedByHand.delete(chat) && !facts.url && !document.activeElement?.closest('textarea, input')) address.current?.focus();
  }, [chat, facts, state]);

  /** Files of the person's for the page: those it asked for, or dropped at a place on it. */
  const give = useCallback(async (all: File[], to: Record<string, string>) => {
    for (const [index, file] of all.entries()) {
      const query = new URLSearchParams({ chat, ...to, name: file.name, last: index === all.length - 1 ? '1' : '0' });
      await fetch(`/api/browser/files?${query}`, { method: 'POST', body: file });
    }
  }, [chat]);

  // ── mouse and finger ──
  const caret = useRef<ReturnType<typeof setTimeout>>();
  const askCaret = useCallback(() => {
    clearTimeout(caret.current);
    caret.current = setTimeout(() => say({ t: 'caret' }), CARET_PAUSE_MS);
  }, [say]);
  useEffect(() => () => clearTimeout(caret.current), []);

  useEffect(() => {
    const at = canvas.current!;
    let pressed = 0; // how often, while a button is down
    let finger: { x: number; y: number; moved: boolean } | null = null;
    let fingers = 0; // how many this touch has had
    let turned = { dx: 0, dy: 0 };
    let under: { clientX: number; clientY: number } | null = null; // where the person points
    let again: ReturnType<typeof setTimeout> | undefined;
    const point = (event: { clientX: number; clientY: number }) => {
      under = { clientX: event.clientX, clientY: event.clientY };
      say({ t: 'at', ...placeOn(at, event), n: ++count.current });
    };
    const pick = (event: Held & { clientX: number; clientY: number }) => {
      moveFrame.cancel();
      const n = ++count.current;
      if (event.shiftKey || event.metaKey || event.ctrlKey) goesOn.current = n;
      say({ t: 'pick', ...placeOn(at, event), n });
    };
    const moveFrame = frameLatest((event: Held & { clientX: number; clientY: number; buttons: number }) => {
      if (live.current.pointing) point(event);
      else say({ t: 'mouse', k: 'move', ...placeOn(at, event), m: heldKeys(event), held: event.buttons, b: 'none' });
    });
    const wheelFrame = frameLatest((event: Held & { clientX: number; clientY: number }) => {
      say({ t: 'mouse', k: 'wheel', ...placeOn(at, event), m: heldKeys(event), ...turned });
      turned = { dx: 0, dy: 0 };
      if (!live.current.pointing) return;
      clearTimeout(again);
      again = setTimeout(() => { if (live.current.pointing && under) point(under); }, POINT_AGAIN_MS);
    });
    const down = (event: MouseEvent) => {
      event.preventDefault(); // the field keeps the keys, and nothing of the window is selected
      field.current?.focus({ preventScroll: true });
      setDay(null);
      lastPress.current = { x: event.clientX, y: event.clientY };
      if (live.current.pointing || event.button > 2) return;
      moveFrame.cancel();
      pressed = Math.max(1, event.detail);
      say({ t: 'mouse', k: 'down', ...placeOn(at, event), m: heldKeys(event), held: event.buttons, b: buttonOf(event), n: pressed });
    };
    const up = (event: MouseEvent) => {
      if (event.button > 2) { // the mouse's own Back and Forward
        if (event.target === at && !live.current.pointing) say({ t: event.button === 3 ? 'back' : 'forward' });
        return;
      }
      if (!pressed) return;
      moveFrame.flush();
      say({ t: 'mouse', k: 'up', ...placeOn(at, event), m: heldKeys(event), held: event.buttons, b: buttonOf(event), n: pressed });
      if (!event.buttons) pressed = 0;
      if (event.button === 0) { // the page's own Copy button, maybe
        putCopied(new Promise((resolve, reject) => {
          const mine = (what: Copied) => { offered.current = null; resolve(what); };
          offered.current = mine;
          setTimeout(() => { if (offered.current === mine) offered.current = null; reject(new Error('nothing copied')); }, COPY_MS);
        }));
      }
      askCaret();
    };
    const move = (event: MouseEvent) => { if (pressed || event.target === at) moveFrame.push(event); };
    const click = (event: MouseEvent) => {
      if (live.current.pointing) pick(event);
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const by = turnOf(event, at.clientHeight);
      turned = { dx: turned.dx + by.dx, dy: turned.dy + by.dy };
      wheelFrame.push(event);
    };
    const touch = (event: TouchEvent) => {
      const [one] = event.touches;
      finger = one && (event.touches.length === 1 || live.current.pointing) ? { x: one.clientX, y: one.clientY, moved: false } : null;
      fingers = Math.max(fingers, event.touches.length);
      if (one && live.current.pointing && fingers === 1) point(one);
    };
    // Pointing by finger: it slides over the page and takes what is outlined where it lifts; two fingers scroll the page.
    const lift = (event: TouchEvent) => {
      const [one] = event.changedTouches;
      if (live.current.pointing && one) {
        event.preventDefault(); // no click of the mouse's after it
        if (fingers === 1) pick({ clientX: one.clientX, clientY: one.clientY, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
      }
      if (!event.touches.length) fingers = 0;
    };
    const slide = (event: TouchEvent) => {
      const [one] = event.touches;
      if (!finger || !one) return;
      if (live.current.pointing && fingers === 1) {
        event.preventDefault();
        moveFrame.push({ clientX: one.clientX, clientY: one.clientY, buttons: 0, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
        return;
      }
      const dx = finger.x - one.clientX;
      const dy = finger.y - one.clientY;
      if (!finger.moved && Math.hypot(dx, dy) < TAP_PX) return;
      event.preventDefault();
      finger = { x: one.clientX, y: one.clientY, moved: true };
      turned = { dx: turned.dx + dx, dy: turned.dy + dy };
      wheelFrame.push({ clientX: one.clientX, clientY: one.clientY, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false });
    };
    const over = (event: DragEvent) => { // a file from this machine: the page gets it where it is let go
      if (!hasOsFileDragTypes(event.dataTransfer?.types)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = 'copy';
    };
    const drop = (event: DragEvent) => {
      if (!hasOsFileDragTypes(event.dataTransfer?.types)) return;
      event.preventDefault();
      event.stopPropagation();
      field.current?.focus({ preventScroll: true });
      const place = placeOn(at, event);
      void give([...event.dataTransfer!.files], { id: `drop${++count.current}${Date.now()}`, x: String(place.x), y: String(place.y) });
    };
    const menu = (event: Event) => event.preventDefault(); // the page has its own answer to a right press, or none
    at.addEventListener('mousedown', down);
    at.addEventListener('click', click);
    at.addEventListener('wheel', wheel, { passive: false });
    at.addEventListener('touchstart', touch, { passive: true });
    at.addEventListener('touchmove', slide, { passive: false });
    at.addEventListener('touchend', lift, { passive: false });
    at.addEventListener('contextmenu', menu);
    at.addEventListener('dragover', over);
    at.addEventListener('drop', drop);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      moveFrame.cancel();
      wheelFrame.cancel();
      clearTimeout(again);
      at.removeEventListener('mousedown', down);
      at.removeEventListener('click', click);
      at.removeEventListener('wheel', wheel);
      at.removeEventListener('touchstart', touch);
      at.removeEventListener('touchmove', slide);
      at.removeEventListener('touchend', lift);
      at.removeEventListener('contextmenu', menu);
      at.removeEventListener('dragover', over);
      at.removeEventListener('drop', drop);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [say, askCaret, give]);

  // Escape leaves it wherever the window's focus is, and does nothing else then.
  useEffect(() => {
    if (!pointing) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPointing(false);
      setOutline(null);
    };
    window.addEventListener('keydown', leave, true);
    return () => window.removeEventListener('keydown', leave, true);
  }, [pointing]);

  // ── keys ──
  const copy = useCallback((cut: boolean) => {
    const n = ++count.current;
    const taken = new Promise<{ text: string; html: string }>((resolve, reject) => {
      copies.current.set(n, (what) => (what ? resolve(what) : reject(new Error('nothing chosen'))));
    });
    say({ t: 'copy', cut, n });
    putCopied(taken);
  }, [say]);
  const zoom = useCallback((next: number) => {
    live.current.zoom = next;
    zooms.set(chat, next);
    say({ t: 'size', ...size() });
  }, [chat, say, size]);

  useEffect(() => {
    const box = field.current!;
    const sent = new Set<string>();
    let composing = false;
    const down = (event: KeyboardEvent) => {
      setDay(null);
      lastPress.current = null;
      const read = readKey(event);
      if (read.act === 'field' || read.act === 'window') return;
      event.preventDefault();
      event.stopPropagation();
      if (read.act === 'send') {
        sent.add(event.code);
        say({ t: 'key', ...read.key });
        askCaret();
      } else if (read.act === 'copy' || read.act === 'cut') copy(read.act === 'cut');
      else if (read.act === 'anew') say({ t: 'reload', anew: true });
      else if (read.act === 'address') address.current?.select();
      else if (read.act === 'larger' || read.act === 'smaller') zoom(stepZoom(live.current.zoom, read.act === 'larger' ? 1 : -1));
      else if (read.act === 'plain') zoom(1);
      else say({ t: read.act });
    };
    const up = (event: KeyboardEvent) => {
      if (!sent.delete(event.code)) return;
      event.stopPropagation();
      say({ t: 'key', k: 'up', key: event.key, code: event.code, n: event.keyCode, at: event.location, m: heldKeys(event) });
    };
    const compose = (event: CompositionEvent) => { composing = true; say({ t: 'compose', text: event.data }); };
    const composed = (event: CompositionEvent) => {
      composing = false;
      say(event.data ? { t: 'text', text: event.data } : { t: 'compose', text: '' });
      box.value = '';
      askCaret();
    };
    const input = () => { // words that came with no key: an emoji from the system's list, a dictation
      if (composing || !box.value) return;
      say({ t: 'text', text: box.value });
      box.value = '';
    };
    const paste = async (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const held = event.clipboardData;
      const text = held?.getData('text/plain') ?? '';
      const html = held?.getData('text/html') ?? '';
      const own = text ? [] : [...(held?.files ?? [])];
      say({ t: 'paste', text, html, files: await Promise.all(own.map(carried)) });
      askCaret();
    };
    const chosen = (event: ClipboardEvent) => { event.preventDefault(); copy(event.type === 'cut'); }; // the app's own Edit menu
    box.addEventListener('keydown', down);
    box.addEventListener('keyup', up);
    box.addEventListener('compositionstart', compose);
    box.addEventListener('compositionupdate', compose);
    box.addEventListener('compositionend', composed);
    box.addEventListener('input', input);
    box.addEventListener('paste', paste);
    box.addEventListener('copy', chosen);
    box.addEventListener('cut', chosen);
    return () => {
      box.removeEventListener('keydown', down);
      box.removeEventListener('keyup', up);
      box.removeEventListener('compositionstart', compose);
      box.removeEventListener('compositionupdate', compose);
      box.removeEventListener('compositionend', composed);
      box.removeEventListener('input', input);
      box.removeEventListener('paste', paste);
      box.removeEventListener('copy', chosen);
      box.removeEventListener('cut', chosen);
    };
  }, [say, askCaret, copy, zoom]);

  const send = (picked: FileList | null) => {
    const wanted = files.current;
    files.current = null;
    if (wanted && picked) void give([...picked], { id: wanted.id });
  };

  const [listPoint, setListPoint] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!listed || !canvas.current) { setListPoint(null); return; }
    const box = canvas.current.getBoundingClientRect();
    setListPoint({ x: box.left + listed.x * box.width, y: box.top + (listed.y + listed.h) * box.height });
  }, [listed]);

  // A day, a time, a colour: the system's own picker, at the page's field. Once that is drawn: before, it opens in the
  // window's corner (seen on Windows).
  useEffect(() => {
    if (!day) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        try { calendar.current?.showPicker(); } catch { setDay(null); } // the press was too long ago: typing still works
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [day]);

  // The right press, where the page has no menu of its own. The rows and their words are Orca's (browser-page-context-menu-items.tsx).
  const pageRows = ({ typing, chosen, link, image }: Menu): PopupMenuItem[] => {
    const picture = `/api/browser/image?${new URLSearchParams({ chat, url: image })}`;
    const on = (act: () => void) => () => { field.current?.focus({ preventScroll: true }); act(); };
    const words = (text: string) => () => { void navigator.clipboard.writeText(text).catch(() => {}); };
    const web = (address: string) => /^(https?|mailto):/i.test(address);
    const brief = chosen.replace(/\s+/g, ' ');
    const parts: PopupMenuItem[][] = [
      typing ? [{ label: 'Undo', action: on(() => say({ t: 'edit', what: 'undo' })) }, { label: 'Redo', action: on(() => say({ t: 'edit', what: 'redo' })) }] : [],
      typing ? [
        { label: 'Cut', disabled: !chosen, action: on(() => copy(true)) },
        { label: 'Copy', disabled: !chosen, action: on(() => copy(false)) },
        { label: 'Paste', action: on(() => { void pasteInto(field.current!, (text) => say({ t: 'paste', text, html: '', files: [] })).catch(() => {}); }) },
        { label: 'Select All', action: on(() => say({ t: 'edit', what: 'selectAll' })) },
      ] : [],
      link ? [
        ...(web(link) ? [{ label: 'Open Link In Default Browser', action: () => openLink(link) }] : []),
        { label: 'Copy Link Address', action: words(link) },
      ] : [],
      image ? [
        { label: 'Save Image', action: () => { const save = document.createElement('a'); save.href = picture; save.download = ''; save.click(); } },
        { label: 'Copy Image', action: () => {
          const png = fetch(picture).then((got) => (got.ok ? got.blob() : Promise.reject(new Error('no picture')))).then((got) => convertImageBlobToPng(got));
          void navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).catch(() => {});
        } },
        ...(web(image) ? [{ label: 'Copy Image Address', action: words(image) }] : []),
      ] : [],
      chosen ? [
        ...(typing ? [] : [{ label: 'Copy', action: on(() => copy(false)) }]),
        { label: `Search Google for “${brief.length > 32 ? `${brief.slice(0, 31)}…` : brief}”`,
          action: on(() => say({ t: 'go', to: `https://www.google.com/search?${new URLSearchParams({ q: chosen })}` })) },
      ] : [],
      !typing && !link && !image && !chosen ? [
        { label: 'Back', disabled: !facts.back, action: press('back') },
        { label: 'Forward', disabled: !facts.forward, action: press('forward') },
        { label: 'Reload', action: press('reload') },
      ] : [],
      !typing && !link && !image && !chosen && facts.url ? [
        { label: 'Open Page In Default Browser', action: () => openLink(facts.url) },
        { label: 'Copy Page URL', action: words(facts.url) },
      ] : [],
    ];
    return parts.filter((rows) => rows.length).flatMap((rows) => rows.map((row, index) => ({ ...row, separatorBefore: index === 0 })));
  };

  const answer = (given: Answer) => {
    if (asked) say({ t: 'answer', id: asked.id, ...given });
    if (asked?.kind === 'passkey' && given.yes) openLink(facts.url);
    setAsked(null);
    if (view.current?.contains(document.activeElement)) field.current?.focus({ preventScroll: true });
  };
  const press = (act: string) => () => { say({ t: act }); field.current?.focus({ preventScroll: true }); };
  return (
    <div ref={pane} className="fm-browser" data-pointing={pointing ? '' : undefined}>
      <form className="fm-browser-bar" onSubmit={(event) => {
        event.preventDefault();
        go(typed ?? facts.url);
        setTyped(null);
        field.current?.focus({ preventScroll: true });
      }}>
        <Tooltip label="Back" side="bottom">
          <button type="button" className="fm-icon" aria-label="Back" disabled={!facts.back} onClick={press('back')}><ArrowLeft aria-hidden /></button>
        </Tooltip>
        <Tooltip label="Forward" side="bottom">
          <button type="button" className="fm-icon" aria-label="Forward" disabled={!facts.forward} onClick={press('forward')}><ArrowRight aria-hidden /></button>
        </Tooltip>
        <Tooltip label={facts.loading ? 'Stop' : 'Reload'} side="bottom">
          <button type="button" className="fm-icon" aria-label={facts.loading ? 'Stop' : 'Reload'} onClick={press(facts.loading ? 'stop' : 'reload')}>
            {facts.loading ? <X aria-hidden /> : <ArrowClockwise aria-hidden />}</button>
        </Tooltip>
        <label className="fm-browser-address"><Globe aria-hidden />
        <input ref={address} aria-label="Search or enter URL" placeholder="Search or enter URL" autoComplete="off" autoCapitalize="none" autoCorrect="off"
          spellCheck={false} enterKeyHint="go" value={typed ?? facts.url} onChange={(event) => setTyped(event.currentTarget.value)}
          onFocus={(event) => event.currentTarget.select()} onBlur={() => setTyped(null)}
          onMouseDown={({ button, currentTarget: input }) => {
            pressed.current = button === 0 && document.activeElement !== input;
            if (!pressed.current) return;
            // As Orca's address bar: nothing selected under the press, or it counts as dragging the text and ends as a caret.
            input.focus();
            input.setSelectionRange(0, 0);
          }}
          onClick={({ currentTarget: input }) => {
            if (pressed.current && input.selectionStart === input.selectionEnd) input.select();
            pressed.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setTyped(null);
            field.current?.focus({ preventScroll: true });
          }} /></label>
        <Tooltip label="Point" side="bottom">
          <button type="button" className="fm-icon" aria-label="Point" aria-pressed={pointing} disabled={!facts.url || state === 'fetching'} onClick={() => {
            setPointing((on) => !on);
            setOutline(null);
            field.current?.focus({ preventScroll: true });
          }}><CursorClick aria-hidden /></button>
        </Tooltip>
        <Tooltip label="Browser menu" side="bottom">
          <button ref={more} type="button" className="fm-icon" aria-label="Browser menu" aria-haspopup="menu" aria-expanded={menu}
            onClick={() => setMenu((open) => !open)}><DotsThree aria-hidden weight="bold" /></button>
        </Tooltip>
      </form>
      <div ref={view} className="fm-browser-view">
        <canvas ref={canvas} className="fm-browser-page" data-browser-page="" onMouseLeave={() => setOutline(null)} />
        {outline && <div className="fm-browser-outline" style={{
          left: outline.x * (canvas.current?.offsetWidth ?? 0), top: outline.y * (canvas.current?.offsetHeight ?? 0),
          width: outline.w * (canvas.current?.offsetWidth ?? 0), height: outline.h * (canvas.current?.offsetHeight ?? 0),
        }} />}
        <textarea ref={field} className="fm-browser-keys" aria-label={facts.title || 'Browser'} autoComplete="off" autoCapitalize="none"
          autoCorrect="off" spellCheck={false} />
        <PdfFind isOpen={finding} onClose={closeFind} eventBusRef={finder as never} />
        {day && <input ref={calendar} key={`${day.kind} ${day.x} ${day.y}`} className="fm-browser-day" type={day.kind} defaultValue={day.now} aria-label={facts.title || 'Browser'}
          min={day.least || undefined} max={day.most || undefined} step={day.step || undefined}
          style={{ left: `${day.x * 100}%`, top: `${day.y * 100}%`, width: `${day.w * 100}%`, height: `${day.h * 100}%` }}
          onInput={(event) => say({ t: 'fill', value: event.currentTarget.value })} tabIndex={-1} />}
        <input ref={picker} type="file" hidden onChange={(event) => { send(event.currentTarget.files); event.currentTarget.value = ''; }} />
        {state === 'fetching' && <div className="fm-browser-coming"><ProgressCue label="Browser" percent={percent} /></div>}
        {state === 'failed' && instead && <p role="status" className="fm-terminal-status">This system blocks the browser in an AppImage
          <button type="button" onClick={() => openLink(instead.url)}>Get the {instead.name}</button></p>}
        {state === 'failed' && !instead && <p role="status" className="fm-terminal-status">The browser didn’t open
          <button type="button" onClick={() => { setState(null); setAttempt((n) => n + 1); }}>Retry</button></p>}
        {asked && asked.kind !== 'beforeunload' && <PageQuestion key={asked.id} asked={asked} onAnswer={answer}
          focus={!!view.current?.contains(document.activeElement)} />}
        {importing && <BrowserImport chat={chat} onClose={() => { setImporting(false); field.current?.focus({ preventScroll: true }); }} />}
      </div>
      {listed && listPoint && canvas.current && <PopupMenu anchor={field.current!} point={listPoint} label={facts.title || 'Browser'} singleChoice
        items={listed.rows.map((row, index) => ({ key: String(index), label: row.label, disabled: row.off, checked: index === listed.now,
          action: () => { say({ t: 'choose', row: index }); field.current?.focus({ preventScroll: true }); } }))}
        close={() => setListed(null)} />}
      {pageMenu && <PopupMenu anchor={field.current!} point={pageMenu.point} label={facts.title || 'Browser'} items={pageRows(pageMenu)} close={() => setPageMenu(null)} />}
      {menu && more.current && <PopupMenu anchor={more.current} point="bottom-end" label="Browser menu" close={() => setMenu(false)} items={[
        { label: 'Import browser data…', userOnly: true, action: () => setImporting(true) },
        { label: 'Find on page', separatorBefore: true, disabled: !facts.url, action: openFind },
        { label: 'Zoom out', separatorBefore: true, action: () => zoom(stepZoom(live.current.zoom, -1)) },
        { label: 'Reset zoom', action: () => zoom(1) },
        { label: 'Zoom in', action: () => zoom(stepZoom(live.current.zoom, 1)) },
        { label: 'Hard Reload', separatorBefore: true, disabled: !facts.url, action: () => say({ t: 'reload', anew: true }) },
        { label: 'Open in default browser', disabled: !facts.url, action: () => openLink(facts.url) },
      ]} />}
      {asked?.kind === 'beforeunload' && address.current && <ActionConfirm destructive
        pending={{ action: { label: 'Leave' }, trigger: address.current, title: bare(asked.from), question: asked.text || bare(asked.from) }}
        onClose={() => answer({ yes: false })} onConfirm={() => answer({ yes: true })} />}
    </div>
  );
}
