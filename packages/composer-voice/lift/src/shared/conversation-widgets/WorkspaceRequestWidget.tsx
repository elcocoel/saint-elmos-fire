"use client";

import { useRef, useState } from "react";

import { InteractionSubmissionGate } from "./interaction-submission";

export interface WorkspaceRequestPrompt {
  requestId: string;
  /** The agent's own words for what it needs the folder to do. A suggestion. */
  reason?: string;
  /** A short label the agent would use. A suggestion; the person's pick decides. */
  suggestedMount?: string;
  requestedRights?: "rw" | "ro";
  /** The agent's display name, for the sentence. */
  agentLabel?: string;
}

export interface WorkspaceRequestWidgetProps {
  request: WorkspaceRequestPrompt;
  /**
   * Whether this browser can hand over a folder at all. `showDirectoryPicker`
   * is Chromium-only; Safari and Firefox have OPFS, which is an origin-private
   * sandbox and not the person's folders. When false the card says so plainly
   * rather than offering a button that cannot work — and never an upload
   * widget dressed as a workspace.
   */
  supported: boolean;
  /**
   * MUST reach `showDirectoryPicker()` while the click's transient user
   * activation is still live — the condition Chromium actually enforces, and
   * the one measured in `test/workspace-acquisition-browser.test.mts`. That
   * activation survives microtasks but not an awaited round trip, so the host
   * calls the picker FIRST and does its grant write afterwards.
   */
  onChoose: () => Promise<void> | void;
  onDecline: () => Promise<void> | void;
  /** A transport/grant failure the host wants shown on the card, retryably. */
  errorLabel?: string | null;
}

/** "Choose a workspace" — the conversational half of workspace acquisition. */
export function WorkspaceRequestWidget({
  request,
  supported,
  onChoose,
  onDecline,
  errorLabel,
}: WorkspaceRequestWidgetProps) {
  const [submitting, setSubmitting] = useState(false);
  const submissionGate = useRef(new InteractionSubmissionGate());

  // NOT async: `onChoose` is invoked in this handler's own call, so the picker
  // is reached while the gesture is still live. Awaiting anything slow here
  // first would let the activation lapse and Chromium would refuse the picker.
  function choose() {
    if (submissionGate.current.pending) return;
    setSubmitting(true);
    void submissionGate.current
      .run(() => onChoose())
      .catch(() => {
        // The host owns and renders the failure; keep this card retryable.
      })
      .finally(() => setSubmitting(false));
  }

  async function decline() {
    if (submissionGate.current.pending) return;
    setSubmitting(true);
    try {
      await submissionGate.current.run(() => onDecline());
    } catch {
      // Same: the host renders it, the card stays answerable.
    } finally {
      setSubmitting(false);
    }
  }

  const who = request.agentLabel?.trim() || "This agent";
  const reason = request.reason?.trim();
  const readOnly = request.requestedRights === "ro";
  const rights = readOnly ? "read it" : "work in it";
  /**
   * Stated ALWAYS, not only when the agent supplied no reason.
   *
   * The access used to appear solely as a fallback for a missing reason, so a
   * read-only request with a reason read exactly like a read-write one — while
   * the host opened a read-write picker regardless. The host now opens the
   * picker in this very mode and records it on the canonical grant, so this
   * sentence is a description of what happens rather than a hopeful label.
   */
  const access = readOnly ? "read-only access" : "read and write access";

  return (
    <section className="se-workspace-request" data-widget-body="workspace-request">
      <div className="se-workspace-request__facts">
        <p className="se-workspace-request__title">Choose a workspace</p>
        <p className="se-workspace-request__line">
          {who} needs a folder to {reason || rights}.{" "}
          <span className="se-workspace-request__quiet">
            Asking for {access}. The folder stays in this browser.
          </span>
        </p>
        {request.suggestedMount?.trim() && (
          <p className="se-workspace-request__line se-workspace-request__quiet">
            Suggested name: {request.suggestedMount.trim()} — you choose the folder.
          </p>
        )}
        {!supported && (
          <p className="se-workspace-request__problem">
            This browser cannot grant access to a local folder. Use a
            Chromium-based browser for browser workspaces.
          </p>
        )}
        {errorLabel && (
          <p className="se-workspace-request__problem">{errorLabel}</p>
        )}
      </div>
      <div className="se-workspace-request__actions">
        {supported && (
          <button
            type="button"
            disabled={submitting}
            onClick={choose}
            className="se-workspace-request__choose"
          >
            {submitting ? "Choosing…" : "Choose folder"}
          </button>
        )}
        <button
          type="button"
          disabled={submitting}
          onClick={() => void decline()}
          className="se-workspace-request__decline"
        >
          Not now
        </button>
      </div>
    </section>
  );
}
