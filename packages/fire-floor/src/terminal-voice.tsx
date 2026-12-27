// Fire: voice on a terminal agent.
// Under a terminal agent's terminal there is no text box: the terminal is where the user types. Fire's one composer
// (ActiveFoot: the same voice, draft and lane a chat has) is only laid out anew, by terminal-voice.css:
//   - the composer's bottom row is a strip below the terminal: access, agent and model, the voice and language chip,
//     where the agent works, and Stop while it works. Access and the model are the CLI's own, so they show read-only
//     (the engine answers them: terminal_agents.options_view); the text field, Send and attach are not drawn;
//   - the voice controls (the orb, its modes, its settings and mute, their running feedback) and the notes above them
//     (the mic's state, stop audio) float over the terminal as one piece, as they are. It starts at the terminal's top
//     right, below its bar, where a terminal's lines rarely reach; the user drags it anywhere in the terminal, with a
//     mouse or a finger that rests on it first, from any part of it that is not a control. Its place is this device's (localStorage), kept as
//     a share of the room around it, so it stays in the pane as the pane changes size.
// Words spoken still go into the agent's PTY as one paste, then Enter, once it is ready (engine terminal_agents.py).
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { FINGER_HOLD, fingerLift, type FingerLift } from '@elmo/ui/finger-hold';
import { frameLatest } from '@elmo/ui/frame-latest';
import { keepVoicePlace, placeAt, placeIn, readVoicePlace, VOICE_PLACE_KEY, type Box } from './terminal-voice-place';
import './terminal-voice.css';

export { DEFAULT_VOICE_PLACE, VOICE_PLACE_KEY, type VoicePlace } from './terminal-voice-place';

/** A press that moves less than this (px) is a press, not a drag. */
const DRAG_SLOP = 4;
/** What a press in the piece leaves to the control under it. */
const CONTROL = 'button, a, input, select, textarea, label, [role="button"], [role="radio"], [role="menuitem"], [role="slider"], [role="dialog"], [popover], [tabindex]';

/** A terminal agent's composer, in its pane: its terminal's strip and floating voice in the terminal view, the composer
 *  as a chat has it in the chat view. One element either way, so a flip never remounts the composer. */
export function TerminalAgentDock({ view, children }: { view: 'chat' | 'terminal'; children: ReactNode }) {
  const dock = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = dock.current;
    const body = root?.parentElement;
    if (view !== 'terminal' || !root || !body) return;
    let place = readVoicePlace();
    let parts: { footer: HTMLElement; status: HTMLElement | null; voice: HTMLElement } | null = null;
    const screenOf = () => body.querySelector<HTMLElement>('[data-fire-terminal] .fm-terminal-split');
    const find = () => {
      const footer = root.querySelector<HTMLElement>('.se-control-dock');
      const voice = root.querySelector<HTMLElement>('.se-control-dock-layout > [data-widget="voice-controls"]');
      const status = root.querySelector<HTMLElement>('.se-control-dock-layout > [data-widget="status-bar"]');
      return footer && voice ? { footer, status, voice } : null;
    };
    // The room: the terminal's screen (below its bar), less the floating rhythm on each side.
    const room = (footer: HTMLElement): Box => {
      const screen = screenOf()?.getBoundingClientRect();
      const strip = footer.getBoundingClientRect();
      const inset = parseFloat(getComputedStyle(root).getPropertyValue('--fm-voice-float-inset')) || 0;
      const top = screen ? screen.top : body.getBoundingClientRect().top;
      const bottom = screen ? Math.min(screen.bottom, strip.top) : strip.top;
      const left = screen?.left ?? strip.left;
      const right = screen?.right ?? strip.right;
      return { left: left + inset, top: top + inset, width: Math.max(0, right - left - 2 * inset), height: Math.max(0, bottom - top - 2 * inset) };
    };
    const size = (status: HTMLElement | null, voice: HTMLElement) => ({
      width: voice.offsetWidth, height: (status?.offsetHeight ?? 0) + voice.offsetHeight,
    });
    // Both parts of the piece are placed in the strip's own box (they are drawn in it), the notes above the controls.
    const draw = () => {
      parts = find();
      for (const part of [parts?.status, parts?.voice]) for (const [name, value] of Object.entries(FINGER_HOLD)) part?.setAttribute(name, value);
      if (!parts) return;
      const { footer, status, voice } = parts;
      const at = placeIn(room(footer), size(status, voice), place);
      const origin = footer.getBoundingClientRect();
      const x = Math.round(at.left - origin.left - footer.clientLeft);
      const y = Math.round(at.top - origin.top - footer.clientTop);
      const above = status?.offsetHeight ?? 0;
      if (status) status.style.translate = `${x}px ${y}px`;
      voice.style.translate = `${x}px ${y + above}px`;
      root.toggleAttribute('data-placed', true);
    };
    const drawFrame = frameLatest<null>(draw);
    drawFrame.flush();
    draw();
    // Redrawn when the pane, the terminal's screen, the strip or the piece changes size, and when the terminal (it opens
    // after a moment) or the composer remounts its parts.
    const sizes = new ResizeObserver(() => drawFrame.push(null));
    let watched: HTMLElement[] = [];
    const watch = () => {
      const now = find();
      const next = [body, screenOf(), now?.footer, now?.status, now?.voice].filter((part): part is HTMLElement => !!part);
      if (next.length === watched.length && next.every((part, i) => part === watched[i])) return;
      sizes.disconnect();
      for (const part of next) sizes.observe(part);
      watched = next;
      drawFrame.push(null);
    };
    watch();
    const remounts = new MutationObserver(watch);
    remounts.observe(root, { childList: true, subtree: true });
    const terminal = body.querySelector(':scope > .fm-agent-view');
    if (terminal) remounts.observe(terminal, { childList: true });

    // The drag: from any part of the piece that is not a control, by mouse or touch.
    let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean; target: HTMLElement; lift: FingerLift } | null = null;
    const moveFrame = frameLatest<{ x: number; y: number }>((point) => {
      if (!drag || !parts) return;
      const { footer, status, voice } = parts;
      const box = room(footer);
      place = placeAt(box, size(status, voice), drag.left + point.x - drag.x, drag.top + point.y - drag.y);
      draw();
    });
    const piece = (target: EventTarget | null) => {
      if (!(target instanceof Element) || !parts) return null;
      const part = [parts.status, parts.voice].find((el) => el?.contains(target));
      return part && !target.closest(CONTROL) ? part : null;
    };
    const down = (event: PointerEvent) => {
      if (drag || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
      const part = piece(event.target);
      if (!part || !parts) return;
      const at = placeIn(room(parts.footer), size(parts.status, parts.voice), place);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: at.left, top: at.top, moved: false, target: part, lift: fingerLift(event) };
      try { part.setPointerCapture(event.pointerId); } catch { /* the drag still follows the window's moves */ }
      event.preventDefault();
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id || !drag.lift.carries(event)) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_SLOP) return;
      if (!drag.moved) root.toggleAttribute('data-dragging', true);
      drag.moved = true;
      moveFrame.push({ x: event.clientX, y: event.clientY });
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      moveFrame.flush();
      const moved = drag.moved;
      drag.lift.end();
      try { drag.target.releasePointerCapture(drag.id); } catch { /* already released */ }
      drag = null;
      root.toggleAttribute('data-dragging', false);
      if (moved) keepVoicePlace(place);
    };
    const cancel = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      moveFrame.cancel();
      drag.lift.end();
      drag = null;
      root.toggleAttribute('data-dragging', false);
      place = readVoicePlace();
      drawFrame.push(null);
    };
    // Another window of this device moved it: this one follows.
    const kept = (event: StorageEvent) => {
      if (event.key !== VOICE_PLACE_KEY || drag) return;
      place = readVoicePlace();
      drawFrame.push(null);
    };
    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', cancel);
    window.addEventListener('storage', kept);
    return () => {
      sizes.disconnect();
      remounts.disconnect();
      drawFrame.cancel();
      moveFrame.cancel();
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', up);
      root.removeEventListener('pointercancel', cancel);
      window.removeEventListener('storage', kept);
      root.removeAttribute('data-placed');
      root.removeAttribute('data-dragging');
      for (const part of root.querySelectorAll<HTMLElement>('.se-control-dock-layout > [data-widget]')) part.style.translate = '';
    };
  }, [view]);
  return <div ref={dock} className="fm-agent-dock" data-agent-dock={view}>{children}</div>;
}
