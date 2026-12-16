// Fire shim at the boundary of: orca src/shared/project/project-types.ts
// Mode: shim
// Modifications: Orca's project types reach the repository and host types. The carried task-provider code reads ProjectProviderIdentity as a type only; the shim declares it as Orca's file does (lines 34-39).
export type ProjectProviderIdentity = {
  provider: 'github'
  owner: string
  repo: string
  host?: string
}
