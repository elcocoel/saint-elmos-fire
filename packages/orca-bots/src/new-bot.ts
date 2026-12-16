// New bot, as Orca 1.4.310 makes one: the dialog's fields, defaults, checks and the one bots.create it sends, from Orca's
// own code (lift/ref/…/components/bots/NewBotDialog.tsx and the parts it opens: NewBotPictureButton, NewBotPurposeField,
// BotRunsOnPicker, BotAgentLaunchPicker, BotProjectPicker, use-new-bot-picture, use-bot-agent-setup, new-bot-draft;
// the shared code they run is lifted in lift/src and runs here). Fire's dialog (packages/side-pane/src/bot-page/
// NewBotDialog.tsx) draws this model in Fire's look; nothing here decides anything Orca's code doesn't.
//
// The read is GET /api/bots/new (engine/fire_engine/orca_bot_settings.py read_new_bot): the host's bots.agentChoices
// (the agents its New bot offers and the one it starts on, from the host's own detection: hostBotAgentChoices), its
// projects (project.list, repo.list), its permission settings and its platform (Orca names the local host by it). A
// model list is GET /api/bots/new/models?agent= (agentSession.modelCatalog, no workspace: a bot has none yet).
import { BOT_NAME_MAX_LENGTH } from '../lift/src/shared/bot-types'
import { BOT_PURPOSE_MAX_LENGTH, proposalCreateParams, type BotProposal } from '../lift/src/shared/bots/bot-proposal'
import { newBotAgent } from '../lift/src/shared/bots/bot-agent-choices'
import {
  BOT_AVATAR_SOURCE_TYPES, MAX_BOT_AVATAR_SOURCE_BYTES, PICKABLE_BOT_MASCOT_IDS, mascotAvatar, type BotMascotId
} from '../lift/src/shared/bot-avatar'
import { BOT_AVATAR_TOO_SMALL, drawSquareBotAvatar } from '../lift/src/shared/bots/bot-avatar-square'
import { BOT_AVATAR_COLORS, DEFAULT_BOT_AVATAR_COLOR, isDarkBotAvatarColor } from '../lift/src/shared/bots/bot-avatar-color'
import { BOT_AVATAR_OUTFITS, wornBotOutfit } from '../lift/src/shared/bots/bot-avatar-outfit'
import { botLaunchFromChoices, type BotLaunch } from '../lift/src/shared/bots/bot-launch'
import { sliceAtCodeUnitLimit } from '../lift/src/shared/text/surrogate-safe-text-slice'
import { LOCAL_EXECUTION_HOST_ID } from '../lift/src/shared/execution-host/execution-host'
import { getProjectHostIds } from '../lift/src/shared/project/catalog/project-compatibility-host-merge'
import type { Project } from '../lift/src/shared/project/project-types'
import type { Repo } from '../lift/src/shared/repository/repo-types'
import { BotCreate } from '../lift/src/shared/rpc-contract/bots-lifecycle-params'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-support'
import { resolveNewChatPermissionForSettings } from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentChatPermissionMode } from '../lift/src/shared/agent-launch/permissions/agent-chat-permission-values'
import type { BotAgent } from '../lift/src/shared/bot-types'
import { label } from './settings'

/** GET /api/bots/new. */
export type NewBotRead = {
  botsEnabled: boolean
  /** bots.agentChoices as the host answers it; null while it can't (the Agent field says Finding agents…). */
  agentChoices: { agents: string[]; defaultAgent?: string; unavailable?: Record<string, string> } | null
  /** process.platform of the host the bot runs on (getLocalExecutionHostLabel names it). */
  hostPlatform: string | null
  /** project.list's projects and repo.list's repos as the host answers them; hostProjects() keeps this host's. */
  projects: NewBotProject[]
  repos: { id: string; connectionId?: string | null; executionHostId?: string }[]
  /** Settings › Agents' permission keys on the host, for the Default permission's value. */
  permissionSettings: Record<string, unknown>
}

export type NewBotProject = { id: string; displayName: string; badgeColor?: string; sourceRepoIds?: string[] }

/** The projects on the host the bot runs on, sorted by name (BotProjectPicker's useBotHostProjects). Fire reads no
 *  project host setups, so a project's hosts are its repos' (getExplicitProjectHostIds), else this one. */
export function hostProjects(read: NewBotRead | null): NewBotProject[] {
  if (!read) return []
  const repos = read.repos as unknown as Repo[]
  return read.projects
    .filter((project) =>
      getProjectHostIds({ ...project, sourceRepoIds: project.sourceRepoIds ?? [] } as unknown as Project, [], repos)
        .has(LOCAL_EXECUTION_HOST_ID))
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
}

/** One agent's models (GET /api/bots/new/models), as agentSession.modelCatalog lists them. */
export type NewBotModel = {
  id: string
  label: string
  isDefault: boolean
  efforts: { value: string; label: string }[]
  supportsFastMode?: boolean
}

export const NEW_BOT = {
  nameMax: BOT_NAME_MAX_LENGTH,
  purposeMax: BOT_PURPOSE_MAX_LENGTH,
  /** NewBotPurposeField: the count shows once the text nears the limit. */
  purposeCounterFrom: Math.floor(BOT_PURPOSE_MAX_LENGTH * 0.8),
  mascots: PICKABLE_BOT_MASCOT_IDS as readonly string[],
  colors: BOT_AVATAR_COLORS as readonly string[],
  defaultColor: DEFAULT_BOT_AVATAR_COLOR,
  outfits: BOT_AVATAR_OUTFITS as readonly string[],
  /** The file chooser offers what the intake reads (BOT_AVATAR_ACCEPT, less .icns). */
  accept: [...BOT_AVATAR_SOURCE_TYPES].join(',')
}

/** A swatch's and an outfit's names, as BotPictureLook names them. */
const COLOR_NAMES: Record<string, string> = {
  '#b3dbf4': 'bots.new.colorSky', '#ffffff': 'bots.new.colorWhite', '#c9b8e8': 'bots.new.colorLavender',
  '#f4c4cf': 'bots.new.colorPink', '#f8cfa8': 'bots.new.colorPeach', '#f6e3a1': 'bots.new.colorButter',
  '#c5dfb5': 'bots.new.colorSage', '#b5e3d8': 'bots.new.colorMint', '#8fa3b8': 'bots.new.colorSlate',
  '#3a3f4b': 'bots.new.colorGraphite', '#1f2126': 'bots.new.colorInk'
}
const OUTFIT_NAMES: Record<string, string> = {
  tie: 'bots.new.outfitTie', detective: 'bots.new.outfitDetective', 'hard-hat': 'bots.new.outfitHardHat',
  reviewer: 'bots.new.outfitReviewer', 'night-shift': 'bots.new.outfitNightShift', artist: 'bots.new.outfitArtist',
  scientist: 'bots.new.outfitScientist', party: 'bots.new.outfitParty', security: 'bots.new.outfitSecurity'
}
export const colorName = (color: string): string => (COLOR_NAMES[color] ? label(COLOR_NAMES[color]) : color)
export const outfitName = (outfit: string | null): string =>
  outfit === null ? label('bots.new.outfitNone') : OUTFIT_NAMES[outfit] ? label(OUTFIT_NAMES[outfit]) : outfit

/** Any image the user gives, as Orca takes it in (bot-avatar-intake, squareAvatarPng): at most 10 MB, PNG, JPEG, WebP or
 *  GIF, cropped square from its center and drawn at 512 px, as base64 PNG. Throws the intake line's words. */
export async function picturePng(blob: Blob): Promise<string> {
  if (blob.size > MAX_BOT_AVATAR_SOURCE_BYTES) throw new Error(label('bots.avatar.intake.tooBig'))
  if (blob.type && !BOT_AVATAR_SOURCE_TYPES.has(blob.type)) throw new Error(label('bots.avatar.intake.type'))
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(blob) } catch { throw new Error(label('bots.avatar.intake.type')) }
  try {
    const square = drawSquareBotAvatar(bitmap, bitmap.width, bitmap.height)
    try {
      return square.canvas.toDataURL('image/png').replace(/^data:[^,]*,/, '')
    } finally {
      square.canvas.width = 0
      square.canvas.height = 0
    }
  } catch (error) {
    throw new Error(label((error as Error).message === BOT_AVATAR_TOO_SMALL ? 'bots.avatar.intake.tooSmall' : 'bots.avatar.intake.type'))
  } finally {
    bitmap.close()
  }
}

// ── the picture (use-new-bot-picture.ts) ───────────────────────────────────

/** New bot's picture before it exists: a mascot (an index into the pickable ones), its tile color (null: sky blue), its
 *  outfit (null: none), or an upload (base64 PNG) saved once the bot is made. */
export type NewBotPicture = {
  mascot: number
  color: string | null
  outfit: string | null
  upload: string | null
}

/** firstMascot: it opens on a random mascot, so no bot is created without a picture. */
export function firstPicture(random: () => number = Math.random): NewBotPicture {
  return { mascot: Math.floor(random() * PICKABLE_BOT_MASCOT_IDS.length), color: null, outfit: null, upload: null }
}

/** The mascot's tile as Fire's BotAvatar draws it: its color (sky blue for none), a light rim on a dark one. */
export function pictureTile(picture: NewBotPicture): { mascot: string; color: string; rim: boolean } {
  const color = picture.color ?? DEFAULT_BOT_AVATAR_COLOR
  return { mascot: PICKABLE_BOT_MASCOT_IDS[picture.mascot] ?? PICKABLE_BOT_MASCOT_IDS[0], color, rim: isDarkBotAvatarColor(color) }
}

/** The dialog's top band (NewBotTopBand): the picture's color. */
export const pictureBand = (picture: NewBotPicture): string => picture.color ?? DEFAULT_BOT_AVATAR_COLOR

/** createBot's avatar fields (use-new-bot-picture): the mascot shown (or the one before an upload, kept if the upload is
 *  refused); a color only when not sky blue and no upload shows; an outfit only when one is worn and no upload shows. */
function pictureParams(picture: NewBotPicture): { avatar: string; avatarColor?: string; avatarOutfit?: string } {
  const id = (PICKABLE_BOT_MASCOT_IDS[picture.mascot] ?? PICKABLE_BOT_MASCOT_IDS[0]) as BotMascotId
  const showingUpload = picture.upload !== null
  const outfit = wornBotOutfit(picture.outfit)
  return {
    avatar: mascotAvatar(id),
    ...(showingUpload || !picture.color ? {} : { avatarColor: picture.color }),
    ...(showingUpload || !outfit ? {} : { avatarOutfit: picture.outfit as string })
  }
}

// ── the agent (use-bot-agent-setup.ts, BotAgentLaunchPicker.tsx) ─────────────

/** What the Agent field keeps: an agent with the model and options picked for it and a permission, or 'chat-default'
 *  (Chat default: the host's default agent on the owner's chat defaults), or null (nothing picked yet). */
export type NewBotAgentPick =
  | { agent: string; model?: string; effort?: string; fastMode?: boolean; permissionMode?: AgentChatPermissionMode }
  | 'chat-default'
  | null

/** The bot's setup as Create sends it (BotAgentSetup). */
export type NewBotSetup = { agent: BotAgent; launch?: BotLaunch; permissionMode?: AgentChatPermissionMode }

/** The agent Chat default runs (useBotAgentSetup's chatDefaultAgent): the host's default among its choices, else the
 *  highest-priority one, else the host's default as it says, else Claude. */
export function chatDefaultAgent(read: NewBotRead | null): string {
  const choices = (read?.agentChoices?.agents ?? []) as BotAgent[]
  const defaultAgent = read?.agentChoices?.defaultAgent
  return newBotAgent(choices, defaultAgent) ?? defaultAgent ?? 'claude'
}

/** The setup the dialog shows and sends (useBotAgentSetup: `followed`): the owner's pick, until the host lacks its
 *  agent; Chat default (and nothing picked) is the default agent on its defaults. A pick keeps only what was chosen
 *  (botAgentSetupFromDraft: botLaunchFromChoices drops what follows the defaults). */
export function agentSetup(read: NewBotRead | null, pick: NewBotAgentPick): NewBotSetup {
  const fallback = chatDefaultAgent(read)
  const choices = read?.agentChoices?.agents ?? []
  if (!pick || pick === 'chat-default' || (choices.length && !choices.includes(pick.agent))) return { agent: fallback as BotAgent }
  const launch = botLaunchFromChoices({
    ...(pick.model ? { model: pick.model } : {}),
    options: {
      ...(pick.effort ? { effort: pick.effort } : {}),
      ...(pick.fastMode ? { fastMode: 'true' } : {})
    }
  })
  const permissionMode = agentChatPermissionModes(pick.agent)?.modes.find((mode) => mode === pick.permissionMode)
  return { agent: pick.agent as BotAgent, ...(launch ? { launch } : {}), ...(permissionMode ? { permissionMode } : {}) }
}

/** Chat default is the field's choice (useBotAgentSetup's chatDefault.chosen): the default agent, nothing else picked. */
export function chatDefaultChosen(read: NewBotRead | null, pick: NewBotAgentPick): boolean {
  const setup = agentSetup(read, pick)
  return setup.agent === chatDefaultAgent(read) && !setup.launch && !setup.permissionMode
}

/** The permissions an agent offers (Ask, Accept edits, Auto, Full access), and the one its chats start on by default
 *  on this host (the "Default" badge: resolveNewChatPermissionForSettings); none for an agent without modes. */
export function agentPermissions(read: NewBotRead | null, agent: string): {
  modes: AgentChatPermissionMode[]; defaultMode: AgentChatPermissionMode | null; own: boolean
} {
  const support = agentChatPermissionModes(agent)
  if (!support?.modes.length) return { modes: [], defaultMode: null, own: false }
  const resolved = resolveNewChatPermissionForSettings(agent, (read?.permissionSettings ?? null) as never)
  const own = resolved?.choice === 'own'
  const defaultMode = resolved && resolved.choice !== 'own'
    ? (savedChatPermissionMode(support, resolved.choice) as AgentChatPermissionMode | undefined) ?? null : null
  return { modes: [...support.modes], defaultMode, own }
}

// ── the host (BotRunsOnPicker, BotComputerPicker) ─────────────────────────

/** The host the bot runs on, named as Orca names its local host from the host's platform (execution-host.ts
 *  getLocalExecutionHostLabel(platform), its words): Local Mac, Local Windows, Local Linux, else This computer. Its
 *  fallback reads the browser, which Fire leaves to its platform layer, so the engine says the platform. Fire is paired
 *  with one Orca, so this is the one host it offers. */
const LOCAL_HOST_LABELS: Record<string, string> = { darwin: 'Local Mac', win32: 'Local Windows', linux: 'Local Linux' }
export const hostLabel = (read: NewBotRead | null): string =>
  LOCAL_HOST_LABELS[read?.hostPlatform ?? ''] ?? 'This computer'

// ── the checks and the write (NewBotDialog.handleSubmit) ──────────────────

export type NewBotForm = {
  name: string
  purpose: string
  picture: NewBotPicture
  pick: NewBotAgentPick
  projectId: string | null
}

/** draftOf: a purpose given before the box is cut as typing would be. */
export const initialPurpose = (purpose?: string): string => sliceAtCodeUnitLimit(purpose?.trim() ?? '', BOT_PURPOSE_MAX_LENGTH)

/** editedProposal with no proposal: a typed purpose makes the bot from {name, purpose}; none, from its name alone. */
function editedProposal(form: NewBotForm, name: string): BotProposal | null {
  const purpose = form.purpose.trim()
  return purpose ? ({ name, purpose } as BotProposal) : null
}

/** What blocks Create, each field's reason (shown once Create is pressed), as Orca's dialog says it. */
export type NewBotBlocks = {
  name: boolean
  purposeTooLong: boolean
  /** The host lists no agent (No agents available), or is still finding them (Finding agents…). */
  agents: 'none' | 'finding' | null
}

export function newBotBlocks(form: NewBotForm, read: NewBotRead | null): NewBotBlocks {
  const choices = read?.agentChoices?.agents
  return {
    name: !form.name.trim(),
    purposeTooLong: form.purpose.trim().length > BOT_PURPOSE_MAX_LENGTH,
    agents: choices === undefined ? 'finding' : choices.length === 0 ? 'none' : null
  }
}

export const blocked = (blocks: NewBotBlocks): boolean => blocks.name || blocks.purposeTooLong || blocks.agents !== null

/** The project Create sends: one of this host's, else none (useBotProjectSelection). */
const hostProject = (form: NewBotForm, read: NewBotRead | null): string | undefined =>
  form.projectId && hostProjects(read).some((project) => project.id === form.projectId) ? form.projectId : undefined

/** bots.create's params as Orca's New bot sends them, checked with Orca's own BotCreate schema; and the upload Create
 *  saves to the bot once it exists (bots.avatar.upload), if one shows. Throws Orca's words when the schema refuses. */
export function createWrite(form: NewBotForm, read: NewBotRead | null): {
  write: { method: 'bots.create'; params: Record<string, unknown> }; upload: string | null
} {
  const name = form.name.trim()
  const setup = agentSetup(read, form.pick)
  const made = editedProposal(form, name)
  const projectId = hostProject(form, read)
  const params: Record<string, unknown> = {
    ...(made
      ? proposalCreateParams(made, setup.agent, { templatePackages: true, skills: [], templateNameShown: undefined })
      : { name }),
    ...setup,
    ...pictureParams(form.picture),
    ...(projectId ? { projectId } : {})
  }
  const checked = BotCreate.safeParse(params)
  if (!checked.success) throw new Error(checked.error.issues.map((issue) => issue.message).join('; '))
  return { write: { method: 'bots.create', params }, upload: form.picture.upload }
}

/** Whether leaving must confirm (hasUnsavedNewBotDraft): anything typed, picked or uploaded. */
export function unsavedNewBot(form: NewBotForm, opened: NewBotPicture): boolean {
  return form.name !== '' || form.purpose !== '' || form.pick !== null || form.projectId !== null
    || form.picture.mascot !== opened.mascot || form.picture.color !== null || form.picture.outfit !== null
    || form.picture.upload !== null
}

/** Orca's words for a refused Create (botErrorMessage): a taken name, else what Orca said. */
export function createErrorMessage(message: string): string {
  return message.includes('bot_name_taken') ? label('bots.errors.nameTaken') : message
}
