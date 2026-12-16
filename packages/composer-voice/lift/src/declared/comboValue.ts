// comboValue.ts — the free-entry SELECT (combobox) option-merge twin: the `select`
// control MAY carry `freeEntry: true`, and then the door renders a combobox — pick from
// the provider's catalog OR type ANY value — instead of a closed dropdown. This is the
// inference-honesty law reaching the UI: the provider is the authority on its own models,
// so the picker must never REFUSE a model the provider would serve — a model that shipped
// an hour ago, or a stale/foreign current selection. It is the front-of-house peer of the
// backend's provider-truthful enumeration (jarvis/providers._read_codex_available_models).
//
// THIS FILE is only the OPTION MERGE — pure and fixture-locked: given the provider catalog
// and the current value, which options the combobox lists. It is the 1:1 twin of HarnessUI
// Declared/DeclaredComboValue.swift, bound by the shared fixtures
// (fixtures/combo-value.fixtures.json) — never edit one twin alone. The render layer
// (web/render.ts ⇄ DeclaredControls.swift) draws the combobox and accepts free entry; the
// twin decides the LIST so both doors list identically. ADR-0021, ADR-0030.

/**
 * The options a free-entry select lists. Catalog first — the provider's own set, order
 * preserved and de-duplicated — then the current value appended IFF it is a non-empty
 * string not already in the catalog. So a value the catalog doesn't know (typed just now,
 * or a stale/foreign stored selection like a `gpt-5.6-sol` the enumerator hasn't caught up
 * to) is always visible and selectable, never silently dropped. Free entry itself —
 * accepting an arbitrary typed value — is the render layer's job; this twin only guarantees
 * the current value is represented. Empty strings are dropped; empty/nullish current is a
 * no-op (the catalog as-is).
 */
export function mergeComboOptions(
  catalog: readonly string[],
  current: string | null | undefined,
): string[] {
  const out: string[] = [];
  for (const v of catalog) {
    if (v && !out.includes(v)) out.push(v);
  }
  if (current && !out.includes(current)) out.push(current);
  return out;
}
