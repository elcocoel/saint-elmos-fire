"use client";

/**
 * What a room is HOLDING, above whatever was said in it.
 *
 * A transcript answers "what was said". It cannot answer the two questions a
 * person actually walks into a room with — *is anything waiting on me* and *is
 * this room stuck* — because both are properties of the FLOOR, and the floor is
 * not something anybody said. This widget is that, and nothing else.
 *
 * Three states, in the order they matter:
 *
 *   1. **the room is waiting on YOU** — a participant asked a person a question
 *      and the room STOPPED rather than answering for them. This is the loudest
 *      thing a room can be, and until an operator line could be attributed to a
 *      person it could not even be represented;
 *   2. **the room is holding a question of its own** — one participant owes
 *      another. Shown quietly: the room will discharge this on its next beat,
 *      so telling you about it is information, not a demand;
 *   3. **somebody has never spoken.** Invisible in a transcript by construction
 *      — a transcript contains only the people who did.
 *
 * A room holding none of those renders NOTHING. An empty panel that says "no
 * open questions" is a control claiming to have checked something; an absence
 * that occupies no space is the truth (Doctrine 1/2).
 *
 * ALTITUDE: this is a door-neutral widget, not a Fire component. It renders
 * floor state that any door showing a room needs, so its props are declared
 * structurally here — the same way `ConsentApprovalRequest` and
 * `OperatorAskRequest` are — rather than imported from one app's materialized
 * contract copy. A door hands in whatever its own generated `ProjectRoomMinutes`
 * gives it; this widget derives NOTHING, so it can never hold a second opinion
 * about what a room owes.
 */

/** One open obligation on a room's floor. Mirrors `ProjectRoomObligation`. */
export interface RoomObligation {
  asked_by: string;
  asked_by_label?: string;
  owed_by: string;
  owed_by_label?: string;
  quote: string;
  /** The load-bearing field: an obligation an agent holds is the room working;
   *  one a PERSON holds is why the room stopped. Rendered alike, "waiting on
   *  you" would look identical to "working". */
  owed_by_person: boolean;
}

/** How much one seat has contributed. Mirrors `ProjectRoomVoice`. */
export interface RoomVoice {
  agent_id: string;
  label?: string;
  lines: number;
}

/** The subset of a room's minutes this widget renders. Mirrors
 *  `ProjectRoomMinutes` structurally; a door may hand in the whole record. */
export interface RoomMinutes {
  open_floor?: RoomObligation[];
  awaiting_people?: RoomObligation[];
  spoke?: RoomVoice[];
}

export interface RoomMinutesWidgetProps {
  minutes: RoomMinutes | null;
}

export function RoomMinutesWidget({ minutes }: RoomMinutesWidgetProps) {
  if (!minutes) return null;

  const awaiting = minutes.awaiting_people ?? [];
  // The room's own business is everything open that a PERSON does not owe —
  // computed by difference rather than re-derived, so the two lists cannot
  // disagree about the same obligation.
  const roomsOwn = (minutes.open_floor ?? []).filter((item) => !item.owed_by_person);
  const silent = (minutes.spoke ?? []).filter((voice) => voice.lines === 0);

  if (awaiting.length === 0 && roomsOwn.length === 0 && silent.length === 0) return null;

  return (
    <div
      className="border-b border-[var(--border-subtle)] bg-[var(--surface-muted)] px-[var(--s6)] py-[var(--s3)]"
      data-widget-body="room-minutes"
    >
      {awaiting.length > 0 && (
        <div className="mb-[var(--s2)]">
          <div className="font-display text-label uppercase tracking-[var(--letter-spacing-label)] text-[var(--status-warning)]">
            The room is waiting on you
          </div>
          <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
            {awaiting.map((item, index) => (
              <li
                key={`${item.asked_by}-${index}`}
                className="font-body text-body-sm text-[var(--text-primary)]"
              >
                {/* The question verbatim. The room did not paraphrase it when
                    it asked, and a summary here would be this door deciding
                    what the participant meant. */}
                <span className="text-[var(--text-secondary)]">
                  {item.asked_by_label ?? "An unresolved participant"} asked:{" "}
                </span>
                “{item.quote}”
              </li>
            ))}
          </ul>
        </div>
      )}

      {roomsOwn.length > 0 && (
        <div className="mb-[var(--s2)]">
          <div className="font-display text-label uppercase tracking-[var(--letter-spacing-label)] text-[var(--text-secondary)]">
            The room is working on
          </div>
          <ul className="mt-[var(--s1)] space-y-[var(--s1)]">
            {roomsOwn.map((item, index) => (
              <li
                key={`${item.asked_by}-${item.owed_by}-${index}`}
                className="font-body text-body-sm text-[var(--text-secondary)]"
              >
                {item.asked_by_label ?? "An unresolved participant"} →{" "}
                {item.owed_by_label ?? "an unresolved participant"}: “{item.quote}”
              </li>
            ))}
          </ul>
        </div>
      )}

      {silent.length > 0 && (
        <div className="font-body text-body-sm text-[var(--text-secondary)]">
          {/* Not a warning. A seat the room never uses is either the wrong
              participant or a brief that is not working, and both are worth
              noticing before they become a habit. */}
          Has not spoken:{" "}
          {silent.map((voice) => voice.label ?? "Unresolved participant").join(", ")}
        </div>
      )}
    </div>
  );
}
