// The agent at work on a page: Orca's cursor where it acts, a ring where it presses and an edge that breathes round the page
// (Orca's use-browser-agent-cursor.ts), in Fire's colours (browser-pane.css). It never takes the mouse: the person may
// step in at any time. As over Orca's own streamed page, the agent doesn't wait for the cursor to arrive.
import { createAgentCursor } from '@elmo/orca-browser/generated/cursor.js';
import { motionReduced } from '@elmo/ui/reduced-motion';

/** Longer than the edge and the cursor take to fade. */
const FADED_MS = 700;

export type Acts = { on: boolean; x?: number; y?: number; press?: boolean };

/** `page`: the picture, whose place in `host` a part of it is reckoned from. */
export function agentAtWork(host: HTMLElement, page: HTMLElement) {
  let drawn: { layer: HTMLElement; cursor: ReturnType<typeof createAgentCursor> } | null = null;
  let fading: ReturnType<typeof setTimeout> | undefined;
  const gone = () => {
    clearTimeout(fading);
    drawn?.cursor.destroy();
    drawn?.layer.remove();
    drawn = null;
  };
  const draw = () => {
    const layer = document.createElement('div');
    layer.className = 'browser-agent-cursor-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.append(Object.assign(document.createElement('div'), { className: 'browser-agent-cursor-glow' }));
    host.append(layer);
    void layer.offsetWidth; // drawn once without the edge, so that it fades in
    return { layer, cursor: createAgentCursor(layer, { reducedMotion: motionReduced, onArrived: () => {} }) };
  };
  let moves = 0;
  return {
    gone,
    acts({ on, x, y, press }: Acts) {
      clearTimeout(fading);
      if (!on) {
        drawn?.layer.toggleAttribute('data-agent-active', false);
        drawn?.cursor.setVisible(false);
        fading = setTimeout(gone, FADED_MS);
        return;
      }
      drawn ??= draw();
      drawn.layer.toggleAttribute('data-agent-active', true);
      if (x === undefined || y === undefined || !page.offsetWidth) return;
      const point = { x: page.offsetLeft + x * page.offsetWidth, y: page.offsetTop + y * page.offsetHeight };
      drawn.cursor.moveTo(point, ++moves);
      if (press) drawn.cursor.press(point);
    },
  };
}
