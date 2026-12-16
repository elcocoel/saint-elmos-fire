/**
 * What a control dock is composing TO.
 *
 * The dock used to require an `AgentView`, and that one requirement is the whole
 * reason a room could not mount it: a room has no single agent, so the room grew
 * a second dock, and that second dock froze. The generalization here is the same
 * one `jarvis/room_floor.py` already made at the engine when legacy Council's
 * floor governance was hoisted — *a seat is identified by an opaque id, not by a
 * runtime instance* — and it costs exactly as little on this side.
 *
 * The dock never parses any of these fields. `id` scopes a draft and an in-flight
 * dictation edit and is compared, never read. The two endpoints are
 * **capabilities**: an ABSENT one means the affordance is absent, never present
 * and inert (Doctrine 1 — if it isn't real, show nothing). That distinction is
 * the one that was lost when `hasVoice` bundled "can speak into" with "speaks
 * aloud" and took a room's microphone with it.
 */
export interface ComposerTarget {
  /**
   * Opaque identity for scoping a draft and an active dictation edit. An agent
   * endpoint, a room's session id — the dock is indifferent, and must stay so.
   */
  id: string;
  /** What the person is writing to: an agent's display name, or the room. */
  label: string;
  /**
   * Where an attachment is uploaded. Absent means this target takes no
   * attachments, and the attach affordance is not rendered at all.
   */
  attachmentEndpoint?: string;
  /**
   * Whose voice settings this dock configures. Absent means there is no
   * per-agent voice lane here — which is true of a room, and is why a room's
   * dock shows no per-agent voice settings rather than a dead one.
   */
  voiceEndpoint?: string;
}
