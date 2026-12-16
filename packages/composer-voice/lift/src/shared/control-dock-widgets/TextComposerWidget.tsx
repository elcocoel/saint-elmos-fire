import type {
  ChangeEventHandler,
  ClipboardEventHandler,
  DragEventHandler,
  FormEventHandler,
  KeyboardEventHandler,
  ReactEventHandler,
  ReactNode,
  Ref,
} from "react";
import { useCallback, useLayoutEffect, useRef } from "react";

import { writeComposerValue } from "@elmo/composer-voice/composer-value";
import { SemanticIcon } from "./SemanticIcon";

/**
 * THE text composer. Not a frame around one — this widget draws the form.
 *
 * It was born with a body on 2026-07-18 (`2401872`, ADR-0039) and lost it the
 * same evening: `eeff4e1` added a second legal prop shape — a `content` slot —
 * so the app's incumbent form could be moved inside the wrapper to restore
 * runtime parity, rather than the body being fixed to match. From that commit
 * the body never rendered again, and what shipped the next day under
 * *"finish flagged sovereign composer"* was the slot. `9cf8fae` then deleted
 * the body as dead code, which it was.
 *
 * This is that body restored — not the July one, which never earned its keep,
 * but the one Fire has been proving in production every day since. It is
 * **controlled**: every fact and every event host is passed in, so hoisting it
 * changed no behavior, and a second door mounts it by supplying facts rather
 * than by supplying markup.
 *
 * The rule this file exists to enforce: a widget whose body arrives as a prop
 * is a `<section>` with a name. Sovereign residency is necessary and not
 * sufficient — the body has to be here. A test pins that, by refusing any
 * body-shaped slot in this file; do not soften it to make a comment pass.
 */

/** An attachment already uploaded and now shown as a removable chip. */
export interface ComposerAttachmentView {
  /** Stable identity of the upload; also what removal is keyed by. */
  path: string;
  name: string;
}

/** The one live model fact, when this dock's next send has exactly one. */
export interface ComposerModelFact {
  label?: string | null;
  effort?: string | null;
}

/** Already-derived send presentation. The widget decides nothing about it. */
export interface ComposerSendPresentation {
  state: string;
  disabled: boolean;
  title?: string;
  ariaLabel: string;
}

/** Exact-turn cancellation presentation. The host owns whether a turn exists. */
export interface ComposerTurnStopControl {
  state: "available" | "stopping";
  label: string;
  ariaLabel: string;
  onPress: () => void;
}

/**
 * The words. App-owned (Doctrine 11): the widget owns the shape, the door owns
 * what it says, and neither has to know the other's vocabulary.
 */
export interface TextComposerCopy {
  /** Precedes the target's name on the addressing row, e.g. "To". */
  targetPrefix: string;
  attachmentsLabel: string;
  /** Prefixed to an attachment's name for its remove control. */
  removeAttachmentPrefix: string;
  attachLabel: string;
  uploading: string;
}

export interface TextComposerWidgetProps {
  targetLabel: string;
  /** What a screen reader calls this region. App-owned, and not derived from
   * the visible target row — the two say different things on purpose. */
  regionLabel: string;
  copy: TextComposerCopy;

  /** Placed here only when the status-bar module puts permission in the composer. */
  permissionControl?: ReactNode;

  attachments?: readonly ComposerAttachmentView[];
  onRemoveAttachment?: (path: string) => void;

  value: string;
  placeholder: string;
  disabled?: boolean;
  textareaRef?: Ref<HTMLTextAreaElement>;
  onValueChange: ChangeEventHandler<HTMLTextAreaElement>;
  onSelect?: ReactEventHandler<HTMLTextAreaElement>;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onDrop?: DragEventHandler<HTMLFormElement>;

  /**
   * A target with nowhere to put a file gets no attach control at all, rather
   * than one that opens a picker and then refuses.
   */
  canAttach?: boolean;
  attachDisabled?: boolean;
  onAttachClick?: () => void;
  fileInputRef?: Ref<HTMLInputElement>;
  onFilesPicked?: ChangeEventHandler<HTMLInputElement>;

  /** A live control when the surface has one; otherwise the stated fact. */
  modelControl?: ReactNode;
  modelFact?: ComposerModelFact | null;

  /** Present only while this conversation has one exactly-addressed live turn. */
  turnStop?: ComposerTurnStopControl | null;

  send: ComposerSendPresentation;

  uploading?: boolean;
  errorLabel?: string | null;
}

export function TextComposerWidget({
  targetLabel,
  regionLabel,
  copy,
  permissionControl,
  attachments = [],
  onRemoveAttachment,
  value,
  placeholder,
  disabled = false,
  textareaRef,
  onValueChange,
  onSelect,
  onKeyDown,
  onPaste,
  onSubmit,
  onDrop,
  canAttach = false,
  attachDisabled = false,
  onAttachClick,
  fileInputRef,
  onFilesPicked,
  modelControl,
  modelFact = null,
  turnStop = null,
  send,
  uploading = false,
  errorLabel = null,
}: TextComposerWidgetProps) {
  const statedModel = modelFact?.label ?? null;
  const showModelFact = Boolean(statedModel || modelFact?.effort);
  // Fire: the field is uncontrolled (composer-value.ts says why). Typing stays in the field and reaches the host
  // through onChange; any other change of `value` is written to the field here, before paint, as React would.
  const field = useRef<HTMLTextAreaElement | null>(null);
  const written = useRef<HTMLTextAreaElement | null>(null);
  const setField = useCallback((node: HTMLTextAreaElement | null) => {
    field.current = node;
    if (typeof textareaRef === "function") textareaRef(node);
    else if (textareaRef) (textareaRef as { current: HTMLTextAreaElement | null }).current = node;
  }, [textareaRef]);
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    writeComposerValue(node, value ?? "", { mount: written.current !== node });
    written.current = node;
  });

  return (
    <section
      className="se-text-composer-widget-host"
      data-widget-body="text-composer"
      aria-label={regionLabel}
    >
      <form
        className="se-text-composer-widget"
        onSubmit={onSubmit}
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
      >
        {turnStop ? (
          <button
            type="button"
            className="se-composer-turn-stop"
            data-state={turnStop.state}
            aria-label={turnStop.ariaLabel}
            disabled={turnStop.state === "stopping"}
            onClick={turnStop.onPress}
          >
            <span className="se-composer-turn-stop-mark" aria-hidden="true" />
            <span>{turnStop.label}</span>
          </button>
        ) : null}

        {attachments.length > 0 ? (
          <div className="se-composer-attachments" aria-label={copy.attachmentsLabel}>
            {attachments.map((attachment) => (
              <span
                key={attachment.path}
                className="se-composer-attachment"
                title={attachment.path}
              >
                <SemanticIcon name="image" />
                <span>{attachment.name}</span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment?.(attachment.path)}
                  aria-label={`${copy.removeAttachmentPrefix} ${attachment.name}`}
                >
                  <SemanticIcon name="close" />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div className="se-composer-target-row">
          <span className="se-composer-target" title={targetLabel}>
            {copy.targetPrefix}&nbsp;&nbsp;{targetLabel}
          </span>
          {permissionControl ? (
            <div className="se-composer-permission">{permissionControl}</div>
          ) : null}
        </div>

        <div className="se-composer-editor">
          <textarea
            ref={setField}
            onChange={onValueChange}
            onSelect={onSelect}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder}
            rows={1}
            disabled={disabled}
            className="se-composer-textarea"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={onFilesPicked}
          />
        </div>

        <div className="se-composer-control-row">
          <div className="se-composer-primary-controls">
            {canAttach ? (
              <div className="se-composer-attach">
                <button
                  type="button"
                  title={copy.attachLabel}
                  aria-label={copy.attachLabel}
                  disabled={attachDisabled}
                  onClick={onAttachClick}
                >
                  <SemanticIcon name="add" />
                </button>
              </div>
            ) : null}
          </div>
          <div className="se-composer-model">
            {modelControl ?? (showModelFact ? (
              <div
                className="se-composer-model-fact"
                title={[statedModel, modelFact?.effort].filter(Boolean).join(" · ")}
              >
                {statedModel ? <span>{statedModel}</span> : null}
                {modelFact?.effort ? <small>{modelFact.effort}</small> : null}
              </div>
            ) : null)}
          </div>
          <button
            type="submit"
            disabled={send.disabled}
            title={send.title}
            aria-label={send.ariaLabel}
            className="se-composer-send"
            data-state={send.state}
          >
            <SemanticIcon name="send" />
          </button>
        </div>

        {uploading ? <p className="se-composer-error">{copy.uploading}</p> : null}
        {errorLabel ? <p className="se-composer-error">{errorLabel}</p> : null}
      </form>
    </section>
  );
}
