// A bot's settings view, as Orca 1.4.315 lays it out (lift/ref/…/settings-view/BotSettingsRoot.tsx and its pages), built
// on Orca's own code in lift/: the choices, defaults, row values, page titles and words are Orca's, run here; Fire's
// pages (packages/side-pane/src/bot-page/settings) draw this model in Fire's look. Every change is one of Orca's own
// methods with Orca's own params, checked with Orca's own schema (BotUpdate, strict) before it is sent.
//
// The read (BotSettingsRead) is GET /api/bots/{id}/settings (engine/fire_engine/orca_bot_settings.py); a change is
// POST /api/bots/{id}/settings {method, params}, sent by the engine as the person over Orca's pairing.
import {
  botLookAround,
  lookAroundSupported,
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  type BotLookAround,
  type LookAroundEvery
} from '../lift/src/shared/bots/bot-look-around'
import { lookAroundEveryLabel } from '../lift/src/shared/bots/bot-look-around-every-label'
import {
  botTidyUp,
  formatTidyUpTime,
  TIDY_UP_EVERY_CHOICES,
  tidyUpTimeChoices,
  type TidyUpEvery
} from '../lift/src/shared/bots/bot-tidy-up'
import { botMembersFrom, tidyUpSupported } from '../lift/src/shared/bot-types'
import { BOT_ITEMS_STALE_CHOICES } from '../lift/src/shared/bots/bot-record-schemas'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-values'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-support'
import { resolveNewChatPermissionForSettings } from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-mode'
import { parseBotMemoryFacts, BOT_MEMORY_INDEX_LINE_CAP, countBotMemoryLines, type BotMemoryFact } from '../lift/src/shared/bot-memory-lines'
import { BOT_AGENTS } from '../lift/src/shared/bots/bot-agents'
import { BOT_AVATAR_COLORS, DEFAULT_BOT_AVATAR_COLOR } from '../lift/src/shared/bots/bot-avatar-color'
import { BOT_AVATAR_OUTFITS } from '../lift/src/shared/bots/bot-avatar-outfit'
import { PICKABLE_BOT_MASCOT_IDS } from '../lift/src/shared/bot-avatar'
import { BotAccessDecide, BotUpdate } from '../lift/src/shared/rpc-contract/bots-lifecycle-params'
import { BotChat } from '../lift/src/shared/rpc-contract/bots-params'
import {
  BotItemsOwnerComment,
  BotItemsOwnerOpened,
  BotItemsOwnerReassign,
  BotItemsOwnerSnooze,
  BotItemsOwnerStatus
} from '../lift/src/shared/rpc-contract/bots-items-params'
import { BotSuggestionAct, BotUpNextSeen } from '../lift/src/shared/rpc-contract/bots-look-around-params'
import { BotToolAdd, BotToolsSetHostMcpServers, BotToolTarget } from '../lift/src/shared/rpc-contract/bots-tools-params'
import { BotShareStop } from '../lift/src/shared/rpc-contract/bots-share-params'
import { AutomationUpdate } from '../lift/src/shared/rpc-contract/automations/automation-params'
import { AutomationId, AutomationRunNow } from '../lift/src/shared/rpc-contract/automations/automation-selector-params'
import { OptionsParams } from '../lift/src/shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { BotGroupCreate, BotGroupDelete, BotGroupUpdate } from '../lift/src/shared/bots/bot-group-command-schemas'
import { BotTakeOverParams } from '../lift/src/shared/rpc-contract/bots-params'
import { normalizeWorkspaceCleanupRules } from '../lift/src/shared/workspace-cleanup/workspace-cleanup-policy'
import { translate } from '@/i18n/i18n'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import {
  countValue,
  lookAroundLine,
  lookAroundValue,
  tidyUpLine,
  tidyUpValue,
  whoCanAskValue
} from '@/components/bots/bot-settings-row-states'
import { botSettingsPageTitle, type BotSettingsPage } from '@/components/bots/settings-view/bot-settings-place'
import LABELS from './generated/labels.json'
import KEPT from './kept-words.json'

export type { BotSettingsPage }

/** Orca's English for one of its words (src/generated/labels.json, from the references), values filled in. A word Orca
 *  has since dropped or reworded stays as Fire shows it (src/kept-words.json). */
export function label(key: keyof typeof LABELS | string, values?: Record<string, unknown>): string {
  const en = (KEPT.words as Record<string, string>)[key] ?? (LABELS as Record<string, string>)[key]
  if (en === undefined) throw new Error(`Orca ${ORCA_VERSION} has no word ${key}`)
  return translate(key, en, values)
}

export const ORCA_VERSION = '1.4.315'

/** The record bots.list answers for a bot (Orca's Bot), as much as the pages read. */
export type BotRecord = {
  id: string
  name: string
  agent: string
  hostId?: string
  avatar?: string | null
  avatarColor?: string | null
  avatarOutfit?: string | null
  paused?: boolean
  permissionMode?: string | null
  launch?: { model?: string; options?: Record<string, unknown> } | null
  notifications: { needsPermission: boolean; taskComplete: boolean; couldNotFinish: boolean }
  members?: { id: string; name?: string; source?: string; workspaceId?: string; kind?: string }[]
  lookAround?: BotLookAround
  tidyUp?: { on: boolean; every?: TidyUpEvery; at?: string; since?: number; atSince?: number }
  itemsStale?: (typeof BOT_ITEMS_STALE_CHOICES)[number]
  projectId?: string | null
  skillProjects?: string[]
  folder?: string
  folderWorkspaceId?: string
  [key: string]: unknown
}

/** GET /api/bots/{id}/settings. */
export type BotSettingsRead = {
  bot: BotRecord
  botsEnabled: boolean
  homeKey: string | null
  muted: boolean
  global: { botsEnabled: boolean }
  permissionSettings: Record<string, unknown>
  tidyUp: { setting?: unknown; last?: { at?: number } | null; running?: boolean; turnedOff?: unknown } | null
  agentChoices: { agents?: string[]; unavailable?: unknown; defaultAgent?: string } | null
  tools: { own?: unknown[]; inherited?: unknown[] } | null
  memoryHistory: { rows?: unknown[] } | null
  share: { status?: unknown } | null
  access: { id: string; botId: string }[]
}

/** One change: Orca's method and its params, as POST /api/bots/{id}/settings takes them. */
export type BotWrite = { method: string; params: Record<string, unknown> }

/** A row of the root view (SettingsInsetRow): it opens a page, has a switch, or both. */
export type SettingsRow = {
  id: string
  title: string
  value?: string | null
  detail?: string
  page?: BotSettingsPage
  switch?: { on: boolean; write: BotWrite }
}
export type SettingsGroup = { id: string; title: string; rows: SettingsRow[] }

/** Orca's twelve pages, each with its title (bot-settings-place.ts). */
export const SETTINGS_PAGES: readonly BotSettingsPage[] = [
  'agent', 'permissions', 'computer', 'look-around', 'tidy-up', 'soul', 'memory', 'connectors', 'who-can-ask', 'tools',
  'skills', 'sharing'
]
export const pageTitle = (page: BotSettingsPage): string => botSettingsPageTitle(page)

// ── the writes ──────────────────────────────────────────────────────────────

/** bots.update with only `updates`, checked against Orca's own strict schema; throws Orca's words when it would refuse. */
export function update(botId: string, updates: Record<string, unknown>): BotWrite {
  const checked = BotUpdate.safeParse({ botId, updates })
  if (!checked.success) throw new Error(checked.error.issues.map((issue) => issue.message).join('; '))
  return { method: 'bots.update', params: { updates } }
}

export const writes = {
  name: (bot: BotRecord, name: string) => update(bot.id, { name: name.trim() }),
  paused: (bot: BotRecord, paused: boolean) => update(bot.id, { paused }),
  agent: (bot: BotRecord, agent: string) => update(bot.id, { agent, launch: null }),
  launch: (bot: BotRecord, launch: BotRecord['launch']) => update(bot.id, { launch: launch ?? null }),
  permission: (bot: BotRecord, mode: string | null) => update(bot.id, { permissionMode: mode }),
  /** Only the changed fields, as Orca sends them; the host merges them. */
  lookAround: (bot: BotRecord, patch: Partial<Omit<BotLookAround, 'since'>>) => update(bot.id, { lookAround: patch }),
  tidyUp: (bot: BotRecord, patch: { on?: boolean; every?: TidyUpEvery; at?: string }) => update(bot.id, { tidyUp: patch }),
  itemsStale: (bot: BotRecord, itemsStale: (typeof BOT_ITEMS_STALE_CHOICES)[number]) => update(bot.id, { itemsStale }),
  /** Orca sends all three, the one flipped. */
  notification: (bot: BotRecord, key: keyof BotRecord['notifications']) =>
    update(bot.id, { notifications: { ...bot.notifications, [key]: !bot.notifications[key] } }),
  project: (bot: BotRecord, projectId: string | null) => update(bot.id, { projectId }),
  skillProjects: (bot: BotRecord, skillProjects: string[]) => update(bot.id, { skillProjects }),
  avatarColor: (bot: BotRecord, avatarColor: string | null) => update(bot.id, { avatarColor }),
  mute: (read: BotSettingsRead, muted: boolean): BotWrite => ({
    method: 'ui.setWorkspaceNotificationMuted', params: { worktreeId: read.homeKey, muted }
  }),
  unread: (bot: BotRecord, isUnread: boolean): BotWrite => ({
    method: 'folderWorkspace.update', params: { folderWorkspaceId: bot.folderWorkspaceId, updates: { isUnread } }
  }),
  delete: (deleteFolder: boolean): BotWrite => ({ method: 'bots.delete', params: deleteFolder ? { deleteFolder } : {} }),
  lookNow: (): BotWrite => ({ method: 'bots.lookAround.lookNow', params: {} }),
  tidyNow: (): BotWrite => ({ method: 'bots.tidyUp.now', params: {} }),
  tidyUndo: (rowId: string): BotWrite => ({ method: 'bots.tidyUp.undo', params: { rowId } }),
  botsEnabled: (on: boolean): BotWrite => ({ method: 'settings.update', params: { botsEnabled: on } }),
  create: (name: string, agent?: string): BotWrite => ({ method: 'bots.create', params: { name, ...(agent ? { agent } : {}) } })
}

// ── the choices, as Orca's pages offer them ─────────────────────────────────

const LINE_WORDS = { t: translate, format: (at: number, options: Intl.DateTimeFormatOptions) => uiDateTimeFormat(options).format(at) }

export const choices = {
  agents: BOT_AGENTS,
  /** The picture: Orca's mascots, its tile colors (null puts back sky blue), its outfits (null takes one off). */
  mascots: PICKABLE_BOT_MASCOT_IDS,
  pictureColors: BOT_AVATAR_COLORS,
  defaultPictureColor: DEFAULT_BOT_AVATAR_COLOR,
  outfits: BOT_AVATAR_OUTFITS,
  permissionModes: AGENT_CHAT_PERMISSION_MODES,
  lookAroundEvery: LOOK_AROUND_EVERY_CHOICES.map((every: LookAroundEvery) => ({ id: every, title: lookAroundEveryLabel(every, translate) })),
  lookAroundFocusMax: LOOK_AROUND_FOCUS_MAX_LENGTH,
  tidyEvery: TIDY_UP_EVERY_CHOICES.map((every) => ({
    id: every,
    title: every === 'night' ? label('settings.bots.tidyUp.everyDay') : label('settings.bots.tidyUp.everySevenDays')
  })),
  tidyAt: (current: string) => tidyUpTimeChoices(current).map((at) => ({
    id: at, title: formatTidyUpTime(at, (date, options) => LINE_WORDS.format(date.getTime(), options))
  })),
  itemsStale: BOT_ITEMS_STALE_CHOICES.map((choice) => ({
    id: choice,
    title: choice === 'never' ? label('bots.settingsView.itemsStale.never') : label('bots.settingsView.itemsStale.days', { days: choice })
  }))
}

export const lines = {
  lookAround: (bot: BotRecord, lastLookedAt?: number) => lookAroundLine(botLookAround(bot), lastLookedAt),
  tidyUp: (bot: BotRecord, lastTidiedAt?: number) => tidyUpLine(botTidyUp(bot), lastTidiedAt)
}

// ── the root view ───────────────────────────────────────────────────────────

const NOTIFICATION_KEYS = [
  ['needsPermission', 'settings.bots.notifyNeedsPermission'],
  ['taskComplete', 'settings.bots.notifyTaskComplete'],
  ['couldNotFinish', 'settings.bots.notifyCouldNotFinish']
] as const

/** Who can ask: people on every account connector but Google (useAccessValues). */
const ACCOUNT_PEOPLE_SOURCES = ['slack', 'linear', 'github', 'discord', 'telegram', 'lark']

/** The root's groups in BotSettingsRoot's order: Agent, Project, Schedule, Items, Soul and memory, Access, Sharing,
 *  Notifications. Delete follows them. */
export function settingsRoot(read: BotSettingsRead): SettingsGroup[] {
  const { bot } = read
  const groups: SettingsGroup[] = []
  groups.push({
    id: 'agent', title: label('settings.bots.agent'), rows: [
      { id: 'agent', title: label('settings.bots.agent'), value: bot.agent, page: 'agent' },
      { id: 'permissions', title: label('settings.bots.permissions'), value: bot.permissionMode ?? null, page: 'permissions' },
      { id: 'computer', title: pageTitle('computer'), page: 'computer' },
      { id: 'active', title: label('settings.bots.active'), switch: { on: !bot.paused, write: writes.paused(bot, !bot.paused) } }
    ]
  })
  groups.push({ id: 'project', title: label('bots.settingsView.project'), rows: [
    { id: 'project', title: label('bots.settingsView.boundProject'), value: bot.projectId ?? label('bots.settingsView.standaloneBot') }
  ] })
  if (tidyUpSupported(bot.agent)) {
    const look = botLookAround(bot)
    const tidy = botTidyUp(bot)
    groups.push({ id: 'schedule', title: label('bots.settingsView.schedule'), rows: [
      ...(lookAroundSupported(bot.agent) ? [{
        id: 'look-around', title: pageTitle('look-around'), value: lookAroundValue(look), page: 'look-around' as const,
        switch: { on: look.on, write: writes.lookAround(bot, { on: !look.on }) }
      }] : []),
      { id: 'tidy-up', title: pageTitle('tidy-up'), value: tidyUpValue(tidy), page: 'tidy-up',
        switch: { on: tidy.on, write: writes.tidyUp(bot, { on: !tidy.on }) } }
    ] })
  }
  groups.push({ id: 'items', title: label('bots.settingsView.items'), rows: [
    { id: 'items-stale', title: label('bots.settingsView.itemsStale.shortTitle'),
      value: choices.itemsStale.find((choice) => choice.id === (bot.itemsStale ?? 5))?.title ?? null }
  ] })
  groups.push({ id: 'soul-and-memory', title: label('bots.settingsView.soulAndMemory'), rows: [
    { id: 'soul', title: pageTitle('soul'), page: 'soul' },
    { id: 'memory', title: pageTitle('memory'), page: 'memory' }
  ] })
  const people = ACCOUNT_PEOPLE_SOURCES.reduce((sum, source) => sum + botMembersFrom((bot.members ?? []) as never, source).length, 0)
  groups.push({ id: 'access', title: label('bots.settingsView.access'), rows: [
    { id: 'connectors', title: pageTitle('connectors'), page: 'connectors' },
    { id: 'who-can-ask', title: pageTitle('who-can-ask'), value: whoCanAskValue(people, read.access.length), page: 'who-can-ask' },
    { id: 'tools', title: pageTitle('tools'),
      value: read.tools ? countValue((read.tools.own?.length ?? 0) + (read.tools.inherited?.length ?? 0)) : null, page: 'tools' },
    { id: 'skills', title: pageTitle('skills'), value: countValue((bot.skillProjects ?? []).length), page: 'skills' }
  ] })
  groups.push({ id: 'sharing', title: pageTitle('sharing'), rows: [{ id: 'sharing', title: pageTitle('sharing'), page: 'sharing' }] })
  groups.push({ id: 'notifications', title: label('settings.bots.notifications'), rows: [
    { id: 'mute', title: label('settings.bots.muteNotifications'), detail: label('settings.bots.muteNotificationsDescription'),
      switch: { on: read.muted, write: writes.mute(read, !read.muted) } },
    ...NOTIFICATION_KEYS.map(([key, word]) => ({
      id: `notify-${key}`, title: label(word), switch: { on: bot.notifications[key], write: writes.notification(bot, key) }
    }))
  ] })
  return groups
}

/** The bot row's menu in Orca's order (BotRowContextMenu.tsx); each item's write, where it has one. */
export function rowMenu(read: BotSettingsRead, unread: boolean): { id: string; title: string; write?: BotWrite }[] {
  const { bot } = read
  return [
    { id: 'rename', title: label('bots.row.rename') },
    { id: 'unread', title: unread ? label('bots.row.markRead') : label('bots.row.markUnread'), write: writes.unread(bot, !unread) },
    { id: 'settings', title: label('bots.row.settings') },
    { id: 'share', title: label('bots.row.share') },
    { id: 'pause', title: bot.paused ? label('bots.row.resume') : label('bots.row.pause'), write: writes.paused(bot, !bot.paused) },
    { id: 'copy-path', title: label('bots.row.copyPath') },
    { id: 'mute', title: read.muted ? label('auto.components.sidebar.WorktreeContextMenu.unmuteNotifications')
      : label('auto.components.sidebar.WorktreeContextMenu.muteNotifications'), write: writes.mute(read, !read.muted) },
    { id: 'delete', title: label('bots.row.delete') }
  ]
}

// ── the pages (BotSettingsSubpage's twelve, and the root's header) ─────────────

/** Orca's name for a permission mode (native-chat-permission-mode-labels.ts, kept as a reference). */
export function permissionLabel(mode: AgentChatPermissionMode): string {
  const key = ({
    ask: 'components.native-chat.composer.permissionAsk',
    'accept-edits': 'components.native-chat.composer.permissionAcceptEdits',
    auto: 'components.native-chat.composer.permissionAuto',
    'full-access': 'components.native-chat.composer.permissionFullAccess'
  } as const)[mode]
  return label(key)
}

/** Orca's line under a mode (nativeChatPermissionModeDescription), for this bot's agent. */
export function permissionDetail(mode: AgentChatPermissionMode, agent: string): string {
  const c = 'components.native-chat.composer.'
  if (mode === 'ask') return label(agent !== 'claude' ? `${c}permissionAskSharedDescription` : `${c}permissionAskDescription`)
  if (mode === 'accept-edits') return label(agent === 'antigravity' ? `${c}permissionAcceptEditsAntigravityDescription` : `${c}permissionAcceptEditsDescription`)
  if (mode === 'auto') return label(`${c}permissionAutoDescription`)
  return label(agent === 'codex' ? `${c}permissionFullAccessCodexDescription`
    : agent !== 'claude' ? `${c}permissionFullAccessSharedDescription` : `${c}permissionFullAccessDescription`)
}

export type PermissionChoice = { key: string; title: string; detail: string; on: boolean; isDefault: boolean; write: BotWrite }

/** The Permissions page (BotPermissionSettings): Default follows Settings › Agents on the bot's computer unless a mode
 *  is pinned; an agent that asks no approvals only runs with full access. */
export function permissionPage(read: BotSettingsRead): {
  choices: PermissionChoice[]; pinned: AgentChatPermissionMode | null; reset: BotWrite | null; pinnedLine: string | null
  description: string; asksNoApprovals: boolean
} {
  const { bot } = read
  const support = agentChatPermissionModes(bot.agent)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const saved = support && bot.permissionMode ? savedChatPermissionMode(support, bot.permissionMode) : bot.permissionMode
  const pinned = asksNoApprovals ? null : ((saved as AgentChatPermissionMode | null | undefined) ?? null)
  const modes: readonly AgentChatPermissionMode[] = asksNoApprovals ? ['full-access'] : (support?.modes ?? AGENT_CHAT_PERMISSION_MODES)
  const resolved = asksNoApprovals ? null : resolveNewChatPermissionForSettings(bot.agent, read.permissionSettings as never)
  const defaultIsOwn = resolved?.choice === 'own'
  const defaultMode = resolved && resolved.choice !== 'own' ? resolved.choice : null
  const choices: PermissionChoice[] = [
    ...(defaultIsOwn ? [{
      key: 'own', title: label('settings.agents.permissionOwnShort'),
      detail: label('settings.bots.permissionOwnDescription', { agent: bot.agent }),
      on: pinned === null, isDefault: true, write: writes.permission(bot, null)
    }] : []),
    ...modes.map((mode) => ({
      key: mode, title: permissionLabel(mode), detail: permissionDetail(mode, bot.agent),
      on: asksNoApprovals ? mode === 'full-access' : pinned ? pinned === mode : defaultMode === mode,
      isDefault: defaultMode === mode, write: writes.permission(bot, mode)
    }))
  ]
  return {
    choices, pinned, asksNoApprovals,
    reset: pinned ? writes.permission(bot, null) : null,
    pinnedLine: pinned ? label('settings.bots.permissionPinned', { name: bot.name, mode: permissionLabel(pinned) }) : null,
    description: label('settings.bots.permissionsDescription')
  }
}

/** The Permissions row's value (useBotPermissionRowValue): the pinned mode, else "Default" and what it resolves to. */
export function permissionValue(read: BotSettingsRead): { value: string; isDefault: boolean } {
  const page = permissionPage(read)
  if (page.asksNoApprovals) return { value: permissionLabel('full-access'), isDefault: false }
  if (page.pinned) return { value: permissionLabel(page.pinned), isDefault: false }
  const on = page.choices.find((choice) => choice.on)
  return on ? { value: on.title, isDefault: true } : { value: label('settings.bots.permissionUnknown'), isDefault: true }
}

/** The Computer page (BotComputerPage): this computer, the folder and Copy path. Read-only. */
export function computerPage(bot: BotRecord, folderPath: string | null): { rows: { title: string; value: string }[]; foot: string } {
  return {
    rows: [
      { title: label('bots.settingsView.computer'), value: label('bots.settingsView.thisComputerDetail') },
      { title: label('bots.settingsView.folder'), value: folderPath ?? `~/.orca/bots/${bot.folder ?? ''}` }
    ],
    foot: label('bots.settingsView.computerFoot')
  }
}

/** The picture's mascots and colors Orca offers (bot-avatar-color.ts); the outfit is a stored id or none. */
export const pictureWrites = {
  mascot: (bot: BotRecord, mascot: string) => update(bot.id, { avatar: `mascot:${mascot}` }),
  color: (bot: BotRecord, color: string | null) => update(bot.id, { avatarColor: color }),
  outfit: (bot: BotRecord, outfit: string | null) => update(bot.id, { avatarOutfit: outfit }),
  /** An uploaded picture, as PNG in base64 (bots.avatar.upload). */
  upload: (png: string): BotWrite => ({ method: 'bots.avatar.upload', params: { png } })
}

// ── Soul and Memory: the home folder's files, and Orca's memory methods ─────────

/** A file in the bot's home folder, written through Orca's files.write on the bot's folder workspace. */
export function homeFileWrite(read: BotSettingsRead, relativePath: string, content: string): BotWrite {
  return { method: 'files.write', params: { worktree: `id:${read.homeKey}`, relativePath, content } }
}

export type MemoryView = { facts: BotMemoryFact[]; lines: string; empty: boolean }

/** MEMORY.md as the Memory page lists it (parseBotMemoryFacts), with Orca's line count against its cap. */
export function memoryView(text: string | null): MemoryView {
  const facts = text ? parseBotMemoryFacts(text) : []
  return {
    facts, empty: facts.length === 0,
    lines: label('settings.bots.memoryLines', { count: text ? countBotMemoryLines(text) : 0, cap: BOT_MEMORY_INDEX_LINE_CAP })
  }
}

export const memoryWrites = {
  add: (text: string): BotWrite => ({ method: 'bots.memory.edit', params: { text } }),
  edit: (fact: string, text: string): BotWrite => ({ method: 'bots.memory.edit', params: { fact, text } }),
  forget: (fact: string): BotWrite => ({ method: 'bots.memory.forget', params: { fact } }),
  undo: (id: string): BotWrite => ({ method: 'bots.memory.undo', params: { id } })
}

// ── Orca's own param schemas, checked before a write leaves the page ──────────

type Schema = { safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } } }
/** `{method, params}` once Orca's own schema for `method` takes `params`; throws Orca's words when it wouldn't. */
function checked(method: string, schema: Schema, params: Record<string, unknown>): BotWrite {
  const result = schema.safeParse(params)
  if (!result.success) throw new Error(result.error!.issues.map((issue) => issue.message).join('; '))
  return { method, params }
}

// ── Access: Who can ask, Tools, Skills, Sharing ───────────────────────────────

export type MemberKey = { id: string; source: string; workspaceId?: string }
const memberKey = ({ id, source, workspaceId }: NonNullable<BotRecord['members']>[number]): MemberKey =>
  ({ id, source: source ?? 'slack', ...(workspaceId ? { workspaceId } : {}) })
export const accessWrites = {
  removeMember: (bot: BotRecord, member: NonNullable<BotRecord['members']>[number]) => update(bot.id, { removeMember: memberKey(member) }),
  /** Keep only me: everyone off at once. */
  keepOnlyMe: (bot: BotRecord) => update(bot.id, { removeMembers: (bot.members ?? []).map(memberKey) }),
  addMembers: (bot: BotRecord, members: { id: string; name: string; source: string; workspaceId?: string }[]) => update(bot.id, { addMembers: members }),
  decide: (requestId: string, decision: 'granted' | 'declined') => checked('bots.access.decide', BotAccessDecide, { requestId, decision })
}

export const toolWrites = {
  hostMcpServers: (bot: BotRecord, enabled: boolean) => checked('bots.tools.setHostMcpServers', BotToolsSetHostMcpServers, { botId: bot.id, enabled }),
  add: (bot: BotRecord, config: Record<string, unknown>) => checked('bots.tools.add', BotToolAdd, { botId: bot.id, config }),
  remove: (bot: BotRecord, name: string) => checked('bots.tools.remove', BotToolTarget, { botId: bot.id, name })
}

export const shareWrites = {
  stop: (bot: BotRecord, shareId: string) => checked('bots.share.stop', BotShareStop, { shareId, botId: bot.id })
}

// ── Operating a bot (rows 33–47) ─────────────────────────────────────────────

export const operationWrites = {
  /** The Home Chat, made when the bot has none yet (row 34). */
  openHomeChat: (bot: BotRecord) => checked('bots.chat.open', BotChat, { botId: bot.id }),
  /** The bots' order in the sidebar (row 43). */
  sidebarOrder: (bot: BotRecord, sidebarOrder: number) => update(bot.id, { sidebarOrder }),
  /** A comment on an item; with `questionId` (the open question's event), the answer to it, refused if the bot has
   *  since asked another (BotItemsOwnerComment). */
  /** `images`: committed chat attachments (store paths) the comment carries; other files ride in `text` as `@path`. */
  itemComment: (bot: BotRecord, item: string, text: string, questionId?: string, images?: readonly string[]) =>
    checked('bots.items.owner.comment', BotItemsOwnerComment, { botId: bot.id, item, text, ...(questionId ? { questionId } : {}),
      ...(images?.length ? { images: [...images] } : {}) }),
  /** A move to a status; Waiting carries what it waits on (`note`, useBotItemStatusNotes). */
  itemStatus: (bot: BotRecord, items: string[], status: string, note?: string) =>
    checked('bots.items.owner.status', BotItemsOwnerStatus, { botId: bot.id, items, status, ...(note ? { note } : {}) }),
  /** Who acts on it: another of the user's bots, or the user (BotItemAssigneeRow). */
  itemReassign: (bot: BotRecord, item: string, assignee: { kind: 'bot'; botId: string } | { kind: 'owner' }) =>
    checked('bots.items.owner.reassign', BotItemsOwnerReassign, { botId: bot.id, item, assignee }),
  itemSnooze: (bot: BotRecord, items: { item: string; othersLastEventId: string }[], until: number | null) =>
    checked('bots.items.owner.snooze', BotItemsOwnerSnooze, { botId: bot.id, items, until }),
  itemOpened: (bot: BotRecord, seenEventId?: string) =>
    checked('bots.items.owner.opened', BotItemsOwnerOpened, { botId: bot.id, ...(seenEventId ? { seenEventId } : {}) }),
  suggestionStart: (bot: BotRecord, suggestionId: string) => checked('bots.suggestions.start', BotSuggestionAct, { botId: bot.id, suggestionId }),
  suggestionDismiss: (bot: BotRecord, suggestionId: string) => checked('bots.suggestions.dismiss', BotSuggestionAct, { botId: bot.id, suggestionId }),
  upNextSeen: (bot: BotRecord) => checked('bots.upNext.seen', BotUpNextSeen, { botId: bot.id }),
  automationUpdate: (id: string, updates: Record<string, unknown>) => checked('automation.update', AutomationUpdate, { id, updates }),
  automationRunNow: (id: string) => checked('automation.runNow', AutomationRunNow, { id }),
  automationDelete: (id: string) => checked('automation.delete', AutomationId, { id })
}

// ── Operating a bot, continued: chats, hand-overs and group rooms ─────────────

export const chatWrites = {
  /** A chat row's Delete chat (BotChatRowMenu; never the live Home Chat): Orca's agentSession.delete (row 37). */
  delete: (sessionId: string) => checked('agentSession.delete', OptionsParams, { sessionId })
}

/** Hand to bot… (HandToBotFlow, row 46): the workspace moves under the bot, its agents keep running, in a new chat. */
export function takeOverWrite(bot: BotRecord, workspace: { id: string; name: string; project?: string }, agents: string[], goal?: string): BotWrite {
  const trimmed = goal?.trim()
  return checked('bots.takeOver', BotTakeOverParams, {
    botId: bot.id, chat: 'new', takeOver: { workspace, agents, ...(trimmed ? { goal: trimmed } : {}) }
  })
}

/** Group rooms (row 47): Orca's New group, its rename and its delete; a room's chat itself stays in Orca. */
export const groupWrites = {
  create: (name: string, botIds: string[]) => checked('bots.groups.create', BotGroupCreate, { name: name.trim(), botIds }),
  rename: (groupId: string, revision: number, name: string) => checked('bots.groups.update', BotGroupUpdate, { groupId, revision, name: name.trim() }),
  delete: (groupId: string) => checked('bots.groups.delete', BotGroupDelete, { groupId })
}

// ── Settings › Bots (BotsSettingsPane, rows 48–51) ──────────────────────────

export type BotsGlobalRead = {
  botsEnabled: boolean
  /** Orca's workspaceCleanupPolicy as settings.get gives it; null on a host without automatic cleanup. */
  cleanup: unknown
  /** Orca Cloud team sharing is offered: only then does Orca show Ask before removing access. */
  sharingOffered: boolean
  /** Per connector, whether any bot on this computer is on it (connectorSummary). */
  connected: Record<string, boolean>
}

export type GlobalRow = { id: string; title: string; detail: string; on: boolean; write?: BotWrite; local?: boolean }

/** The switches, in BotsSettingsPane's order: Enable bots; Ask before removing access (only with team sharing; this
 *  window's own preference, never sent); the bot rule of Automatic cleanup, on a host that has it. */
export function globalRows(read: BotsGlobalRead, askRemoveAccess: boolean): GlobalRow[] {
  const rows: GlobalRow[] = [{
    id: 'enable', title: label('settings.bots.enable'), detail: label('settings.bots.enableDescription'), on: read.botsEnabled,
    write: writes.botsEnabled(!read.botsEnabled)
  }]
  if (read.botsEnabled && read.sharingOffered) {
    rows.push({ id: 'ask-remove-access', title: label('settings.bots.askRemoveAccess'),
      detail: label('settings.bots.askRemoveAccessDescription'), on: askRemoveAccess, local: true })
  }
  const policy = read.cleanup as { botWorkspaces?: unknown } | null
  if (policy && typeof policy === 'object' && Object.hasOwn(policy, 'botWorkspaces')) {
    const rules = normalizeWorkspaceCleanupRules(policy)
    rows.push({ id: 'cleanup-bot-workspaces', title: label('components.settings.workspaceCleanup.rules.botWorkspaces'),
      detail: label('components.settings.workspaceCleanup.rules.botWorkspacesDescription'), on: rules.botWorkspaces.enabled,
      write: { method: 'settings.update',
        params: { workspaceCleanupPolicy: { ...rules, botWorkspaces: { enabled: !rules.botWorkspaces.enabled } } } } })
  }
  return rows
}

/** This computer's connectors as Settings › Bots lists them, each with connectorSummary's line. Signing in to any of
 *  them, and the Composio key, happen in Orca. */
export function accountRows(read: BotsGlobalRead): { id: string; title: string; line: string }[] {
  const empty: Record<string, string> = {
    linear: label('settings.bots.noLinearBots'), github: label('settings.bots.noGitHubBots'), google: label('settings.bots.googleNotConnected')
  }
  const titles: [string, string][] = [['slack', 'Slack'], ['linear', 'Linear'], ['github', 'GitHub'], ['google', 'Google']]
  return titles.map(([id, title]) => ({
    id, title, line: read.connected[id] ? label('settings.bots.slackConnected') : empty[id] ?? label('settings.bots.noSlackWorkspaces')
  }))
}

/** The bot card's Share (row 5), as Orca's header names it. */
export const shareActionLabel = (): string => label('bots.settingsView.shareAction')

// ── New bot (src/new-bot.ts) ────────────────────────────────────────────────
export * from './new-bot'
export * from './items'
export * from './workers'
