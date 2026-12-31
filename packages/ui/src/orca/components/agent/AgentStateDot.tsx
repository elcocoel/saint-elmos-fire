// fire: Orca's state dot (AgentStateDot) as Fire draws it, one light per state: an empty ring (idle), the breathing
// working light, the settled one (done), a red ring (failed). Drawn by Orca's sidebar rows (ChatRowContent) and by a
// chat's task list. Its look and its motion are `.fm-dot` in @elmo/side-pane/shell.css.
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Every working light breathes in step: a light that starts later (a chat that just began working) joins the beat
 *  of those already breathing, instead of pulsing out of phase beside them. */
export function useInStep(node: RefObject<HTMLSpanElement | null>, state: string, background: boolean) {
  useLayoutEffect(() => {
    const el = node.current;
    if (!el?.getAnimations) return;
    for (const animation of el.getAnimations()) animation.startTime = 0;
  }, [node, state, background]);
}

/** Orca's state dot (AgentStateDot): drawn for every state, named as Orca names it. `title`: '' where the row says it. */
export function AgentStateDot({ state, title = state }: { state: string; title?: string }) {
  const node = useRef<HTMLSpanElement | null>(null);
  useInStep(node, state, false);
  return <span ref={node} className="fm-dot" data-s={state} data-orca-dot="" title={title || undefined} />;
}
