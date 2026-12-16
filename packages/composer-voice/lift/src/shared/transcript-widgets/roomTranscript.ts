/**
 * Bind one Project Room's durable transcript to `TranscriptPane`.
 *
 * The pane is THE transcript — the one a 1:1 conversation renders — so a room's
 * rendering is a BINDING, not a build. This module is that binding and nothing
 * else: a pure, synchronous adaptation of the engine's
 * `GET /project-rooms/{id}/transcript` payload into the two shapes the pane
 * takes, `Turn[]` and `labelFor`.
 *
 * **The engine's order is kept exactly.** Rows arrive in the canonical sequence
 * the session authority assigned and are mapped one-for-one, in place. Nothing
 * here sorts, groups, merges or de-duplicates — a client that re-ordered a
 * transcript would be inventing a history the ledger does not hold.
 *
 * **A name is resolved, never invented.** The engine attributes a line to a
 * stable Agent UUID and carries no label with it, precisely so a transcript
 * cannot show a name the identity authority has since changed. The label comes
 * from the room's participant facets — the same join the room card renders from
 * — and a speaker those facets cannot resolve (a member removed since they
 * spoke, an org-shared grant since revoked) is rendered UNRESOLVED. It is never
 * given a name derived from its UUID and never silently dropped: it really did
 * speak in the room (Doctrine 1, ADR-0101 §8).
 *
 * **Speech nobody owns is not rendered.** An agent row that reaches here without
 * an acting participant cannot happen through the door — the engine refuses that
 * whole read rather than serving it — so dropping it costs nothing real and
 * closes the one way this binding could put words on screen under no name at all.
 */

import type { AgentEndpoint, Turn } from "./types";

/**
 * What a speaker with no resolvable identity facet is called. Deliberately a
 * statement that the name is UNKNOWN rather than a name — the same wording the
 * session rail already uses for an unresolved member, so one room says one thing
 * about the same person in both places.
 */
export const UNRESOLVED_PARTICIPANT_LABEL = 'Unresolved participant';

/** The authored identity facet, as the room read joins it. */
export type RoomTranscriptIdentity = {
  agent_id: string;
  label?: string | null;
};

/** One member of the room's roster, with its facet resolved at read. */
export type RoomTranscriptParticipant = {
  agent_id: string;
  identity?: RoomTranscriptIdentity | null;
};

export type RoomTranscriptOperatorTurn = {
  kind: 'operator';
  id: string;
  turn_id: string;
  content: string;
  created_at: string;
};

export type RoomTranscriptAgentTurn = {
  kind: 'agent';
  id: string;
  turn_id: string;
  acting_agent_id: string;
  content: string;
  created_at: string;
  complete: boolean;
};

export type RoomTranscriptTurn = RoomTranscriptOperatorTurn | RoomTranscriptAgentTurn;

/** `ProjectRoomTranscript` — the engine's room read, exactly as it answers. */
export type RoomTranscript = {
  schema_version: number;
  session_id: string;
  realm_id: string;
  membership_revision: number;
  participants: RoomTranscriptParticipant[];
  turns: RoomTranscriptTurn[];
};

/**
 * The room's rows in the widget's own shape, in the engine's own order.
 *
 * The agent row's `endpoint` is the canonical Agent UUID. That is the whole
 * reason the widget keys speakers by an opaque string with a `labelFor`
 * injection point rather than by a display name: the key is the identity, and
 * the name is resolved beside it.
 */
export function roomTranscriptTurns(transcript: RoomTranscript): Turn[] {
  const rows: Turn[] = [];
  for (const turn of transcript.turns) {
    if (turn.kind === 'operator') {
      rows.push({
        id: turn.id,
        speaker: 'operator',
        content: turn.content,
        createdAt: turn.created_at,
      });
      continue;
    }
    if (turn.kind !== 'agent' || !turn.acting_agent_id) continue;
    rows.push({
      id: turn.id,
      speechTurnId: turn.turn_id,
      speaker: { endpoint: turn.acting_agent_id },
      content: turn.content,
      createdAt: turn.created_at,
      complete: turn.complete,
    });
  }
  return rows;
}

/**
 * The widget's `labelFor`, resolved from this room's participant facets.
 *
 * A blank stored label is treated as no label: rendering an empty header would
 * be a nameless row wearing a resolved row's clothes.
 */
export function roomSpeakerLabels(
  transcript: RoomTranscript
): (endpoint: AgentEndpoint) => string {
  const byAgentId = new Map<string, string>();
  for (const participant of transcript.participants) {
    const label = participant.identity?.label;
    if (typeof label === 'string' && label.trim()) {
      byAgentId.set(participant.agent_id, label);
    }
  }
  return (endpoint: AgentEndpoint) =>
    byAgentId.get(endpoint) ?? UNRESOLVED_PARTICIPANT_LABEL;
}
