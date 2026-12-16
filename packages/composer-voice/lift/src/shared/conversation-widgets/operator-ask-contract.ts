export type OperatorAskKind = "clarify" | "sudo" | "secret";

/** One atomic thing a runtime is waiting for. Mirrors `AskField` on the wire. */
export type OperatorAskFieldInput =
  | "text"
  | "secret"
  | "choice"
  | "multi_choice"
  | "confirm";

export interface OperatorAskFieldOption {
  value: string;
  label: string;
  detail?: string;
}

export interface OperatorAskField {
  id: string;
  label: string;
  input: OperatorAskFieldInput;
  detail?: string;
  options?: OperatorAskFieldOption[];
  allowFreeText?: boolean;
  optional?: boolean;
}

/** Field id -> the chosen value(s). The shape POSTed to `/api/ask`. */
export type OperatorAskValues = Record<string, string[]>;

/** Form answers must carry a value. Secret skipping is a separate explicit action. */
export function canSubmitOperatorAnswer(kind: OperatorAskKind, value: string): boolean {
  return kind === "clarify" ? value.trim().length > 0 : value.length > 0;
}

/**
 * The accessible label for a field whose own label is empty.
 *
 * A runtime may park on a prompt-less ask (Hermes's `sudo` carries the
 * intent in its KIND, not in prose). The input still needs a name a screen
 * reader can announce, and "Answer" is not one.
 */
export const ASK_KIND_ANSWER_LABEL: Record<OperatorAskKind, string> = {
  clarify: "Answer the operator question",
  sudo: "Enter sudo password",
  secret: "Enter requested secret",
};

export const ASK_INPUT_ANSWER_LABEL: Record<OperatorAskFieldInput, string> = {
  text: "Answer the operator question",
  choice: "Answer the operator question",
  multi_choice: "Select every answer that applies",
  secret: "Enter requested secret",
  confirm: "Confirm",
};

/**
 * The fields to render for an ask.
 *
 * A door that receives `fields` renders exactly what the runtime asked. One
 * that receives a pre-contract chunk gets the same single field synthesised
 * from `prompt`/`choices`/`masked` — the interaction that shape could always
 * express, so nothing renders differently for it.
 */
export function operatorAskFields(ask: {
  kind: OperatorAskKind;
  prompt: string;
  choices?: string[];
  masked?: boolean;
  fields?: OperatorAskField[];
}): OperatorAskField[] {
  if (ask.fields?.length) return ask.fields;
  return [
    {
      id: "answer",
      // The prompt IS the label when there is one; the kind names it when
      // there is not, which is the only place sudo and secret still differ.
      label: ask.prompt || ASK_KIND_ANSWER_LABEL[ask.kind],
      input: ask.masked || ask.kind !== "clarify" ? "secret" : ask.choices?.length ? "choice" : "text",
      options: ask.choices?.map((choice) => ({ value: choice, label: choice })),
      allowFreeText: true,
    },
  ];
}

/** The name a screen reader announces for one field's input. Never empty. */
export function askFieldAnswerLabel(field: OperatorAskField): string {
  return field.label || ASK_INPUT_ANSWER_LABEL[field.input] || "Answer";
}

/**
 * Whether every field that must be answered has been.
 *
 * `optional` fields and secrets are exempt: a secret has its own explicit Skip,
 * and a runtime that marked a field optional meant it.
 */
export function canSubmitOperatorAnswers(
  fields: OperatorAskField[],
  values: OperatorAskValues,
): boolean {
  return fields.every((field) => {
    if (field.optional || field.input === "secret") return true;
    return (values[field.id] ?? []).some((value) => value.trim().length > 0);
  });
}
