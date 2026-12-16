// Lifted from: orca src/shared/window-ownership/window-claims.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claimItemIdentity,
  claimedBotHomesOf,
  claimedWorkspaceClaimsOf,
  cloneWindowClaim,
  hasMembershipClaim,
  hasProjectClaim,
  isBotWindowClaims,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  isTabWindowClaims,
  isWorkspaceWindowClaims,
  projectIdentityOf,
  workspaceIdentityOf,
  type BotWindowClaim,
  type ClaimItemIdentity,
  type ClaimKind,
  type GroupClaimReturnTo,
  type GroupWindowClaim,
  type ProjectIdentity,
  type ProjectWindowClaim,
  type Stage1WindowClaim,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot,
  type WindowOwnershipView,
  type WindowWorkspaceRef,
  type WorkspaceIdentity,
  type WorkspaceSplitWindow,
  type WorkspaceWindowClaim
} from './window-claim-types'
export {
  decodeWindowOwnershipPayload,
  encodeWindowOwnershipPayload,
  parseWindowClaim
} from './window-claim-codec'
