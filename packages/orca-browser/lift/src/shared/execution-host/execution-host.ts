// Fire shim at the boundary of: orca src/shared/execution-host/execution-host.ts
// Mode: shim
// Modifications: the two answers the carried address code asks for, for a typed file path; the picker types none.
export const getCurrentLocalPlatform = (): NodeJS.Platform | null => null
export const parseRoutableExecutionHostId = (_hostId?: string | null): { kind: 'runtime'; environmentId: string } | null => null
