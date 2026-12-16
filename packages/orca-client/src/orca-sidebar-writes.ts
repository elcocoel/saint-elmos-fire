// Writes from Fire's Orca panel to Orca, as Orca's own paired clients send them: the Agents body's read and clear
// (agentActivity.setRead, agentActivity.clear: agent-activity-methods.ts), and the Workspace options menu's settings
// (ui.set, settings.update: the patch each of Orca's own setters sends, packages/orca-sidebar/src/workspace-options.ts).
// The engine sends them over Fire's pairing (POST /api/orca/sidebar/agent-activity and /settings,
// engine/fire_engine/workspace_sidebar.py) and the next reads carry the result, so the panel redraws from Orca's
// answer, never from a guess.
//
// Every write is the user's own (the window commands orca.agentActivity and orca.sidebarSettings, userOnly): only a real press in Fire's window
// sends one. Fire's window can be driven by an agent (surface controls, the relay); a press an agent makes is refused
// here, in the command's words, and nothing is sent (as bot-settings.ts does for a bot's owner changes).
import { surfaceActions } from '@elmo/surface/actions';
import { runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** One Agents-list change: Orca's method and its params. */
export type AgentActivityWrite =
  | Readonly<{ method: 'setRead'; paneKeys: readonly string[]; read: boolean; upToTimestamp?: number }>
  | Readonly<{ method: 'clear'; paneKeys: readonly string[] }>;

/** What an agent is told when its press would change Orca's Agents list. */
export const AGENT_ACTIVITY_USER_ONLY = "Only the user marks Orca's agents read or clears them: it changes Orca's own list on every device.";

async function post(path: string, body: unknown, fetcher: Fetch): Promise<void> {
  const response = await fetcher(`/api/orca/sidebar/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(answer?.error ?? "Orca didn't take that change.");
}

const browserFetch: Fetch = (input, init) => fetch(input, init);
let sendWith: Fetch = browserFetch;

surfaceActions.register(action('orca.agentActivity',
  "Mark Orca's agents read or unread, or clear finished ones, in Orca's Agents list. The user's own.",
  {
    method: { type: 'string', enum: ['setRead', 'clear'] },
    paneKeys: { type: 'array', items: { type: 'string' } },
    read: { type: 'boolean' },
    upToTimestamp: { type: 'number' },
  }, ['method', 'paneKeys'],
  async (args) => {
    try {
      await post('agent-activity', args, sendWith);
      return ok({ applied: true });
    } catch (error) {
      return fail('not_sent', (error as Error).message);
    }
  }, { userOnly: AGENT_ACTIVITY_USER_ONLY }));

/** Sends one change through orca.agentActivity: call it straight from the press, so an agent's press is known as one.
 *  Throws the refusal (the agent's, the engine's or Orca's). */
export async function writeAgentActivity(write: AgentActivityWrite, fetcher?: Fetch): Promise<void> {
  if (write.paneKeys.length === 0) return;
  sendWith = fetcher ?? browserFetch; // a test's fetch, else the page's
  const answer = await runCommand('orca.agentActivity', { ...write, paneKeys: [...write.paneKeys] });
  if (!answer.ok) throw new Error(answer.message);
}

/** What an agent is told when its press would change Orca's sidebar settings. */
export const SIDEBAR_SETTINGS_USER_ONLY = "Only the user changes Orca's sidebar settings: they change Orca's own sidebar on every device.";

/** One Workspace options change: Orca's view fields for ui.set and its settings for settings.update. */
export type SidebarSettingsWrite = Readonly<{ ui?: Readonly<Record<string, unknown>>; settings?: Readonly<Record<string, unknown>> }>;

surfaceActions.register(action('orca.sidebarSettings',
  "Change Orca's sidebar settings (the Workspace options: grouping, sort, filters, card layout and properties) in Orca itself. The user's own.",
  {
    ui: { type: 'object' },
    settings: { type: 'object' },
  }, [],
  async (args) => {
    try {
      await post('settings', args, sendWith);
      return ok({ applied: true });
    } catch (error) {
      return fail('not_sent', (error as Error).message);
    }
  }, { userOnly: SIDEBAR_SETTINGS_USER_ONLY }));

/** Sends one Workspace options change through orca.sidebarSettings: call it straight from the press, so an agent's
 *  press is known as one. Throws the refusal (the agent's, the engine's or Orca's). */
export async function writeSidebarSettings(write: SidebarSettingsWrite, fetcher?: Fetch): Promise<void> {
  if (!write.ui && !write.settings) return;
  sendWith = fetcher ?? browserFetch;
  const answer = await runCommand('orca.sidebarSettings', {
    ...(write.ui ? { ui: { ...write.ui } } : {}), ...(write.settings ? { settings: { ...write.settings } } : {}),
  });
  if (!answer.ok) throw new Error(answer.message);
}
