// Lifted from: orca src/shared/terminal/pty/lifecycle/pty-incarnation.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export type PtyIncarnationId = string

export function isPtyIncarnationId(value: unknown): value is PtyIncarnationId {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}
