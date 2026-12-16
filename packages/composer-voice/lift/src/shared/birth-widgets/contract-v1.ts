export const BIRTH_CEREMONY_PROJECTION_VERSION = 1 as const;

export type BirthCeremonyProjectionVersion = typeof BIRTH_CEREMONY_PROJECTION_VERSION;
export type BirthCeremonyPhaseV1 =
  | "invitation"
  | "conversation"
  | "ready"
  | "creating"
  | "created"
  | "meeting"
  | "failed";
export type BirthCeremonyMomentStateV1 = "unasked" | "forming" | "settled";
export type BirthCeremonyFieldSourceV1 = "agent" | "operator";
export type BirthCeremonyActionToneV1 = "primary" | "secondary" | "warning";

export interface BirthCeremonyOptionV1 {
  id: string;
  label: string;
  hint?: string;
}

export type BirthCeremonyFieldControlV1 =
  | { kind: "text" }
  | { kind: "textarea"; rows?: number }
  | { kind: "select"; options: readonly BirthCeremonyOptionV1[] }
  | { kind: "ranked"; slots: number; options: readonly BirthCeremonyOptionV1[] };

export interface BirthCeremonyFieldV1 {
  id: string;
  label: string;
  value: string | readonly string[];
  source: BirthCeremonyFieldSourceV1;
  note?: string;
  hint?: string;
  control?: BirthCeremonyFieldControlV1;
}

export interface BirthCeremonyMomentV1 {
  id: string;
  title: string;
  question: string;
  state: BirthCeremonyMomentStateV1;
  blocksCreation: boolean;
  fields: readonly BirthCeremonyFieldV1[];
  missing: readonly string[];
}

export interface BirthCeremonyActionV1 {
  id: string;
  label: string;
  detail?: string;
  tone: BirthCeremonyActionToneV1;
  disabled?: boolean;
}

export interface BirthCeremonyCreatedAgentV1 {
  agentId: string;
  handle: string;
  label: string;
  monogram: string;
}

/**
 * The complete, portable input to the birth renderer. It is already projected:
 * a host app supplies facts, validation copy, actions, and field catalogues.
 * The widget owns no route, parser, tenant lookup, storage, or agent lifecycle.
 */
export interface BirthCeremonyProjectionV1 {
  projectionVersion: typeof BIRTH_CEREMONY_PROJECTION_VERSION;
  phase: BirthCeremonyPhaseV1;
  introduction: {
    eyebrow: string;
    body: string;
  };
  moments: readonly BirthCeremonyMomentV1[];
  focusMomentId: string | null;
  settled: number;
  total: number;
  readiness: {
    canCreate: boolean;
    issue: string | null;
  };
  createdAgent: BirthCeremonyCreatedAgentV1 | null;
  actions: readonly BirthCeremonyActionV1[];
  notice: string | null;
}

export class UnsupportedBirthCeremonyProjectionError extends Error {
  readonly receivedVersion: unknown;

  constructor(receivedVersion: unknown) {
    super(`Unsupported birth ceremony projection version: ${String(receivedVersion)}`);
    this.name = "UnsupportedBirthCeremonyProjectionError";
    this.receivedVersion = receivedVersion;
  }
}

export function assertBirthCeremonyProjectionV1(
  value: unknown,
): asserts value is BirthCeremonyProjectionV1 {
  const version = value && typeof value === "object"
    ? (value as { projectionVersion?: unknown }).projectionVersion
    : undefined;
  if (version !== BIRTH_CEREMONY_PROJECTION_VERSION) {
    throw new UnsupportedBirthCeremonyProjectionError(version);
  }
}

