// accentIntent.ts
// harness-core-ts · door-neutral projection twin of
//   apps/packages/HarnessCore/Sources/HarnessCore/Domain/AccentIntent.swift
//
// Pre-registers the native identity-lane vocabulary before the web door grows
// that lane. The wire parser is deliberately tolerant but not normalizing:
// ASCII case is ignored; whitespace and unknown values fall back to neutral,
// exactly like Fire's incumbent AgentVisualIdentity.swift (v1.4 T24).

export type AccentIntent = "warm" | "cool" | "crimson" | "neutral";

export function accentIntent(wire: string | null | undefined): AccentIntent {
  switch ((wire ?? "").toLowerCase()) {
    case "warm":
    case "cool":
    case "crimson":
    case "neutral":
      return (wire ?? "").toLowerCase() as AccentIntent;
    default:
      return "neutral";
  }
}
