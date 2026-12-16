// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { agentDisplayLabel, type AgentView } from '@/lib/domain/types';
import { hasUploadLane } from '@/lib/runtime/runtime-endpoints';
import type { ComposerTarget } from '@/shared/control-dock-widgets';

/**
 * The two Fire bindings into the sovereign dock's target contract — deliberately
 * side by side in one file, because the whole defect this repairs was that the
 * second one did not exist and a whole second dock was written instead.
 *
 * Neither binding may grow behavior. A binding names an opaque id, a label, and
 * which capabilities are genuinely attached; everything else is the dock's.
 */

/**
 * A 1:1 conversation: the entry is the target, and every capability named here
 * is real.
 *
 * **Attachments are named only when there is a lane to name.** The engine
 * serves `{root}/upload` on the agent address form and nowhere else, so a
 * supported runtime genuinely has none — and a target that named one would draw
 * an attach affordance whose every use is a 404. Absent, not disabled
 * (Doctrine 1), and stated HERE, in the one file whose job is to say which
 * capabilities are genuinely attached, rather than by the dock forking.
 *
 * Voice needs no clause: the dock already gates it on the identity's own
 * `capabilities`, and a runtime's identity declares `["text"]`.
 */
export function agentComposerTarget(agent: AgentView): ComposerTarget {
  return {
    id: agent.endpoint,
    label: agentDisplayLabel(agent),
    ...(hasUploadLane(agent.endpoint) ? { attachmentEndpoint: agent.endpoint } : {}),
    voiceEndpoint: agent.endpoint,
  };
}

/**
 * A room: the session is the target. Two capabilities are honestly absent —
 * there is no upload lane for a beat, and no ONE agent whose voice settings
 * this dock would be configuring. Absent, not disabled: a control that cannot
 * work must not be drawn (Doctrine 1). Both become present the day the room
 * grows them, by this function returning a value — never by the dock forking.
 */
export function roomComposerTarget(sessionId: string, label = 'The room'): ComposerTarget {
  return { id: `room:${sessionId}`, label };
}

/**
 * A legacy Council: many agent endpoints, one broadcast. Quarantined but alive
 * (operator ruling 2026-08-07), and it mounts the SAME dock — the point of the
 * target contract is that a surface never needs its own composer to say who it
 * is talking to.
 */
export function councilComposerTarget(participantCount: number): ComposerTarget {
  return {
    id: 'council',
    label: participantCount === 1 ? 'The board' : `The board · ${participantCount}`,
  };
}
