// Fire's bridge to Orca's window ownership (lift/, Orca 1.4.310's src/shared/window-ownership): Fire draws each of Orca's
// windows as a group inside its one window. Orca's main window holds no claim and shows its active workspace (or bot);
// every other window holds claims, and a workspace, or a bot, belongs to exactly one window at a time. In Fire a group
// beside the main one holds exactly one claim (one workspace, or one bot), so Orca's rules decide:
//   - Open in New Window (Fire: Open Beside): assignWindowClaim, which takes the claim from any other window, and a bot's
//     claim takes a workspace claim on the bot's home (K1); a window left with nothing closes.
//   - Move Back to Main Window (Fire: a group's close): releaseWindowClaims, and the window closes.
//   - A workspace or bot that is gone: dropClaimsForItemGone; its window closes.
//   - Show Window: the window that holds a claim, by Orca's item identity (claimItemIdentity).
// Claims carry Orca's local host: Fire reaches each Orca through its own connection, never by host.
import { LOCAL_EXECUTION_HOST_ID } from '../lift/src/shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  parseWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims
} from '../lift/src/shared/window-ownership/window-claims'
import {
  assignWindowClaim,
  claimConflictsWith,
  dropClaimsForItemGone,
  releaseWindowClaims
} from '../lift/src/shared/window-ownership/window-claim-mutations'

export { MAIN_WINDOW_KEY }
export type { WindowClaims }

/** What a group shows, in Orca's words: a workspace (its key), or a bot (its id and its home folder's key). */
export type GroupClaim = Readonly<
  { kind: 'workspace'; workspaceKey: string } | { kind: 'bot'; botId: string; homeWorkspaceKey: string }
>

/** Orca's key for a workspace: a folder workspace's is `folder:<id>` (a bot's home is one), a worktree's its id. Fire's
 *  workspace ids are Orca's keys already (the engine names a folder workspace `folder:<id>`); a bare folder id gets the
 *  prefix. A worktree's id (`repoId::path`) is its key as it is, a folder project's too: the tree marks that workspace a
 *  folder (its repo is one), and a prefix there named no workspace the tree lists, so its group closed as gone. */
export function workspaceKeyOf(id: string, folder: boolean): string {
  return folder && !id.startsWith('folder:') && !id.includes('::') ? `folder:${id}` : id
}

/** The workspace whose layout a group shows (its key, which is Fire's id): the workspace's own, a bot's home. */
export function claimWorkspace(claim: GroupClaim): string {
  return claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
}

export function windowClaim(claim: GroupClaim): WindowClaim {
  return claim.kind === 'bot'
    ? { kind: 'bot', hostId: LOCAL_EXECUTION_HOST_ID, homeWorkspaceKey: claim.homeWorkspaceKey, botId: claim.botId }
    : { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: claim.workspaceKey }
}

export function groupClaim(claim: WindowClaim): GroupClaim | null {
  if (claim.kind === 'bot') return { kind: 'bot', botId: claim.botId, homeWorkspaceKey: claim.homeWorkspaceKey }
  if (claim.kind === 'workspace') return { kind: 'workspace', workspaceKey: claim.workspaceKey }
  return null
}

/** Orca's identity of what a claim names (two claims on one item are the same). */
export function claimIdentity(claim: GroupClaim): string {
  return claimItemIdentity(windowClaim(claim))
}

/** Whether two claims show one layout: the same item, or a bot and its home workspace (Orca's K1, either way round). */
export function sameLayout(a: GroupClaim, b: GroupClaim): boolean {
  const x = windowClaim(a)
  const y = windowClaim(b)
  return claimConflictsWith(x, y) || claimConflictsWith(y, x) ||
    workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, claimWorkspace(a)) === workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, claimWorkspace(b))
}

/** The window (group) other than main that holds a claim on this layout, or null. */
export function ownerOf(windows: readonly WindowClaims[], claim: GroupClaim): string | null {
  for (const entry of windows) {
    if (entry.windowKey === MAIN_WINDOW_KEY) continue
    for (const held of entry.claims) {
      const fire = groupClaim(held)
      if (fire && sameLayout(fire, claim)) return entry.windowKey
    }
  }
  return null
}

/** A group's one claim. */
export function claimOf(windows: readonly WindowClaims[], key: string): GroupClaim | null {
  const held = windows.find((entry) => entry.windowKey === key)?.claims[0]
  return held ? groupClaim(held) : null
}

export type ClaimChange = Readonly<{ windows: readonly WindowClaims[]; closed: readonly string[] }>

/** Open in New Window: `key`'s window holds `claim` alone, taken from any window that held it (which closes). */
export function assignGroup(windows: readonly WindowClaims[], key: string, claim: GroupClaim): ClaimChange {
  // A group shows one thing: what it held before goes back first (Orca's Move Back), then the new claim comes.
  const cleared = releaseWindowClaims(windows, key)
  const result = assignWindowClaim(cleared.windows, key, windowClaim(claim))
  // A window that held a claim on the same layout by another identity (a bot's home as a workspace, a workspace as a
  // bot) gives it up too: Fire draws one layout in one group.
  const others = result.windows.filter((entry) => entry.windowKey !== key && entry.claims.some((held) => {
    const fire = groupClaim(held)
    return !!fire && sameLayout(fire, claim)
  }))
  let next = result.windows
  const closed = [...result.windowsToClose.filter((closedKey) => closedKey !== key)]
  for (const entry of others) {
    const released = releaseWindowClaims(next, entry.windowKey)
    next = released.windows
    closed.push(...released.windowsToClose)
  }
  return { windows: next, closed }
}

/** Move Back to Main Window: the group's claim is released and its window closes. */
export function releaseGroup(windows: readonly WindowClaims[], key: string): ClaimChange {
  const result = releaseWindowClaims(windows, key)
  return { windows: result.windows, closed: result.windowsToClose }
}

/** A workspace (or a bot's home) that is gone: every claim on it drops, and the windows left empty close. */
export function workspaceGone(windows: readonly WindowClaims[], workspaceKey: string): ClaimChange {
  const result = dropClaimsForItemGone(windows, { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey })
  return { windows: result.windows, closed: result.windowsToClose }
}

/** Saved windows, read back strictly by Orca's codec: a claim it would not accept is left out, with its window. */
export function restoreWindows(raw: unknown): WindowClaims[] {
  if (!Array.isArray(raw)) return []
  const out: WindowClaims[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const { windowKey, claims } = entry as { windowKey?: unknown; claims?: unknown }
    if (typeof windowKey !== 'string' || !windowKey || windowKey === MAIN_WINDOW_KEY || seen.has(windowKey)) continue
    const claim = Array.isArray(claims) && claims.length === 1 ? parseWindowClaim(claims[0]) : null
    const fire = claim && groupClaim(claim)
    if (!claim || !fire || out.some((kept) => kept.claims.some((held) => {
      const other = groupClaim(held)
      return !!other && sameLayout(other, fire)
    }))) continue
    seen.add(windowKey)
    out.push({ windowKey, claims: [claim] })
  }
  return out
}
