// Fire shim at the boundary of: orca src/renderer/src/store/slices/editor/types/open-file.ts
// Mode: shim
// Modifications: OpenFile is opaque. Orca's editor file record reaches the editor's file operations, git status and the
// runtime RPC types; the carried tab code reads it only to tell an editor tab from others, which Fire's panes never hold
// in Orca's slice.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type OpenFile = { [member: string]: any }
