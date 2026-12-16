import type { ReactNode } from "react";

export type ConversationHeaderPresentation = "incumbent" | "centered-session";

/**
 * One participant in the conversation this header names.
 *
 * `label` is nullable on purpose: a participant the identity authority could
 * not resolve is rendered as unresolved, never given a name invented from an
 * id (Doctrine 1, ADR-0101 §8). That is the same rule the session rail's room
 * card already follows, stated once here so both obey one resolver.
 */
export type ConversationHeaderParticipant = {
  id: string;
  label: string | null;
  monogram?: string;
  avatarImage?: string;
  /**
   * This participant's own liveness, where the surface has one to state. A
   * room states none — liveness there is a property of the floor, not of any
   * one seat — so it renders none rather than averaging N states into a word.
   */
  stateLabel?: string;
};

export type ConversationHeaderWidgetProps = {
  presentation: ConversationHeaderPresentation;
  /**
   * Who is in this conversation. ONE entry is the ordinary 1:1 case and renders
   * exactly what a single-agent header always rendered; more than one is a
   * room, and it is the SAME header — a room is a conversation with a larger
   * roster, not a second kind of surface with a second kind of header.
   */
  participants: readonly ConversationHeaderParticipant[];
  sessionTitle?: string | null;
  onEditSessionName?: () => void;
  trailing?: ReactNode;
};

/**
 * What a participant with no resolvable identity facet is called.
 *
 * Deliberately the SAME words the room transcript and the session rail use
 * (`transcript-widgets/roomTranscript.ts`), so one room says one thing about
 * the same person everywhere it appears. Not exported: this is a rendering
 * word, and a second export of it would invite a caller to branch on it
 * instead of on `label === null`. The two are pinned equal by
 * `shared-conversation-widget-contracts.test.ts`.
 */
const UNRESOLVED_PARTICIPANT_LABEL = "Unresolved participant";

function participantName(participant: ConversationHeaderParticipant): string {
  return participant.label ?? UNRESOLVED_PARTICIPANT_LABEL;
}

/** A room is named by who is in it — never by a stored title (ADR-0101 §8). */
function composedName(participants: readonly ConversationHeaderParticipant[]): string {
  return participants.map(participantName).join(" · ");
}

function Portrait({ participant }: { participant: ConversationHeaderParticipant }) {
  const resolved = participant.label !== null;
  return (
    <span
      className="se-conversation-header__portrait"
      data-resolved={resolved ? undefined : "false"}
      title={resolved ? participant.label ?? undefined : UNRESOLVED_PARTICIPANT_LABEL}
      aria-hidden="true"
    >
      {resolved ? participant.monogram ?? "" : "?"}
      {participant.avatarImage ? (
        <img
          src={participant.avatarImage}
          alt=""
          draggable={false}
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

export function ConversationHeaderWidget({
  presentation,
  participants,
  sessionTitle,
  onEditSessionName,
  trailing,
}: ConversationHeaderWidgetProps) {
  const centered = presentation === "centered-session";
  const name = composedName(participants);
  // A state label belongs to ONE participant. With a roster there is no single
  // one to speak for, so the slot is empty rather than filled with a guess.
  const soleState = participants.length === 1 ? participants[0].stateLabel : undefined;
  return (
    <div
      className={`se-conversation-header se-conversation-header--${presentation}`}
      aria-label={sessionTitle
        ? `Conversation with ${name}: ${sessionTitle}`
        : `Conversation with ${name}`}
    >
      <div className="se-conversation-header__row">
        <div className="se-conversation-header__identity">
          {centered ? (
            <span className="se-conversation-header__portraits">
              {participants.map((participant) => (
                <Portrait key={participant.id} participant={participant} />
              ))}
            </span>
          ) : null}
          <span className="se-conversation-header__agent">{name}</span>
          {!centered && soleState ? (
            <span className="se-conversation-header__state">{soleState}</span>
          ) : null}
        </div>
        {centered && sessionTitle ? (
          <span className="se-conversation-header__session-control">
            <span className="se-conversation-header__session">{sessionTitle}</span>
            {onEditSessionName ? (
              <button
                type="button"
                className="se-conversation-header__edit-session"
                aria-label="Edit session name"
                title="Edit session name"
                onClick={onEditSessionName}
              >
                Edit
              </button>
            ) : null}
          </span>
        ) : null}
        {trailing ? <div className="se-conversation-header__trailing">{trailing}</div> : null}
      </div>
    </div>
  );
}
