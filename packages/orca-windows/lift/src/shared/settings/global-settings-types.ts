// Fire shim at the boundary of: orca src/shared/settings/global-settings-types.ts
// Mode: shim
// Modifications: Orca's settings type reaches every settings section's types. The carried execution-host and task-source code read GlobalSettings as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type GlobalSettings = any
