"use client";

/**
 * What a room is DOING, above what it is saying.
 *
 * `RoomMinutesWidget` shows the floor — who owes whom an answer. This shows the
 * board: the room's goal, and every piece of delegated work with what actually
 * became of it. They are different questions and neither answers the other. A
 * transcript can tell you an agent said it would fix something; only this can
 * tell you whether a run happened, what it touched, and whether anybody checked.
 *
 * **Evidence and summary are rendered as different things, deliberately.** A
 * run's `summary` is what the agent SAID it did; its `evidence` is what the
 * runtime actually emitted while doing it (bounded tool receipts, derived by the
 * authority from committed `tool.*` rows). A run that claims success and shows
 * no evidence renders as exactly that — a claim with nothing behind it — because
 * flattening the two is how a room becomes a machine for generating confident
 * prose about work nobody did.
 *
 * A room with no goal and no tasks renders NOTHING. An empty board captioned
 * "no work" is a control asserting it checked; an absence that takes no space is
 * the truth (Doctrine 1/2).
 *
 * ALTITUDE: door-neutral, like every widget in this folder. Its props are
 * declared structurally rather than imported from one app's materialized
 * contract copy, and it derives NOTHING — every state below is the authority's
 * own word, so this widget can never hold a second opinion about what a room
 * has done.
 */

/** One execution or evaluation of one task. */
export interface RoomWorkRun {
  run_id: string;
  role: "execution" | "evaluation";
  ran_by?: string;
  terminal?: "completed" | "failed" | "cancelled";
  summary?: string;
  verdict?: "accepted" | "rework";
  detail?: string;
  evidence?: { kind: string; ref: string; name?: string; status?: string }[];
}

/** One piece of delegated work. `state` is the authority's, never re-derived. */
export interface RoomTask {
  delegation_id: string;
  title: string;
  intent?: string;
  state:
    | "open"
    | "accepted"
    | "running"
    | "returned"
    | "failed"
    | "cancelled"
    | "completed";
  assignee?: string;
  proposed_by?: string;
  accepted_by?: string;
  runs?: RoomWorkRun[];
}

export interface RoomWork {
  goal?: { statement: string; context?: string; secretary?: string } | null;
  tasks?: RoomTask[];
  counts?: Record<string, number>;
  open_work?: number;
}

export interface RoomWorkWidgetProps {
  work: RoomWork | null;
  /** Resolve an agent id to the name the rest of the room shows it under. The
   *  SAME resolver the transcript uses, injected rather than duplicated, so one
   *  room cannot name a participant two ways. An unresolvable id gets no
   *  invented name (Doctrine 1). */
  labelFor?: (agentId: string) => string;
}

/** What each state means to a person, in the room's own vocabulary. `returned`
 *  and `completed` are visibly different because the difference is the whole
 *  point: work coming back is not work being done. */
const STATE_TONE: Record<RoomTask["state"], string> = {
  open: "var(--text-secondary)",
  accepted: "var(--text-secondary)",
  running: "var(--status-info, var(--text-primary))",
  returned: "var(--status-warning)",
  failed: "var(--status-danger, var(--status-warning))",
  cancelled: "var(--text-secondary)",
  completed: "var(--status-success, var(--text-primary))",
};

const STATE_WORD: Record<RoomTask["state"], string> = {
  open: "unclaimed",
  accepted: "accepted",
  running: "running",
  returned: "awaiting review",
  failed: "failed",
  cancelled: "stopped",
  completed: "done",
};

export function RoomWorkWidget({ work, labelFor }: RoomWorkWidgetProps) {
  if (!work) return null;
  const tasks = work.tasks ?? [];
  const goal = work.goal ?? null;
  if (!goal && tasks.length === 0) return null;

  const name = (id?: string) =>
    id ? (labelFor ? labelFor(id) : id) : "an unresolved participant";

  return (
    <div
      className="border-b border-[var(--border-subtle)] bg-[var(--surface-muted)] px-[var(--s6)] py-[var(--s3)]"
      data-widget-body="room-work"
    >
      {goal && (
        <div className="mb-[var(--s2)]">
          <div className="font-display text-label uppercase tracking-[var(--letter-spacing-label)] text-[var(--text-secondary)]">
            What this room is for
          </div>
          <div className="mt-[var(--s1)] font-body text-body-sm text-[var(--text-primary)]">
            {goal.statement}
          </div>
        </div>
      )}

      {tasks.length > 0 && (
        <div>
          <div className="font-display text-label uppercase tracking-[var(--letter-spacing-label)] text-[var(--text-secondary)]">
            Work
          </div>
          <ul className="mt-[var(--s1)] space-y-[var(--s2)]">
            {tasks.map((task) => (
              <li key={task.delegation_id} data-task-state={task.state}>
                <div className="font-body text-body-sm text-[var(--text-primary)]">
                  <span style={{ color: STATE_TONE[task.state] }}>
                    [{STATE_WORD[task.state]}]
                  </span>{" "}
                  {task.title}
                </div>
                <div className="font-body text-body-sm text-[var(--text-secondary)]">
                  {/* WHO holds it — the accepted_by the authority proved against
                      a durable admission, falling back to who it was offered to.
                      Those are different facts and the wording says which. */}
                  {task.accepted_by
                    ? `${name(task.accepted_by)} took this`
                    : task.assignee
                      ? `offered to ${name(task.assignee)}`
                      : "unassigned"}
                </div>
                {(task.runs ?? []).map((run) => (
                  <div
                    key={run.run_id}
                    className="mt-[var(--s1)] pl-[var(--s3)] font-body text-body-sm text-[var(--text-secondary)]"
                  >
                    <span className="uppercase tracking-[var(--letter-spacing-label)]">
                      {run.role}
                    </span>{" "}
                    · {name(run.ran_by)} · {run.terminal ?? "running"}
                    {run.verdict ? ` · verdict ${run.verdict}` : ""}
                    {run.summary && (
                      <div className="text-[var(--text-primary)]">{run.summary}</div>
                    )}
                    {/* The distinction this widget exists to keep visible. */}
                    {run.terminal === "completed" && (
                      <div>
                        {run.evidence && run.evidence.length > 0 ? (
                          <>
                            evidence:{" "}
                            {run.evidence
                              .map((item) => item.name ?? item.ref)
                              .join(", ")}
                          </>
                        ) : (
                          <span style={{ color: "var(--status-warning)" }}>
                            reported done with no recorded evidence
                          </span>
                        )}
                      </div>
                    )}
                    {run.detail && <div>{run.detail}</div>}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
