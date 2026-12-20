// Each page's one line under its title: what the page is for.
export const settingsCategories = [
  { id: 'daily', label: 'Daily use', description: 'How tabs, workspaces, the editor, the terminal and notifications behave.' },
  { id: 'appearance', label: 'Appearance', description: 'How Fire looks: theme, fonts, chat, editor, terminal and the rail.' },
  { id: 'agents', label: 'Agents & tools', description: 'How Fire works with each app and the tools your agents can use.' },
  { id: 'connections', label: 'Network & devices', description: 'Your phone, and how it reaches this machine.' },
  { id: 'privacy', label: 'Privacy & permissions', description: 'What Fire may use on this machine, and what it may share.' },
  { id: 'support', label: 'Updates & help', description: 'Versions, updates, help and usage.' },
] as const;

export type SettingsCategory = (typeof settingsCategories)[number]['id'];

const legacy: Record<string, SettingsCategory> = {
  General: 'daily', Editor: 'daily', Input: 'daily', Notifications: 'daily',
  'Keyboard shortcuts': 'daily', Window: 'daily',
  Interface: 'appearance', Chat: 'appearance', Terminal: 'appearance', Rail: 'appearance',
  Phone: 'connections', 'Agent Session Search': 'privacy', 'macOS permissions': 'privacy',
  'Developer Permissions': 'privacy', 'Connectors and MCPs': 'agents',
  Updates: 'support', Help: 'support', 'Stats & Usage': 'support',
};

export function settingsCategory(section = 'daily'): string {
  return legacy[section] ?? section;
}
