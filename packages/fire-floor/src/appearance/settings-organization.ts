// Each page's one line under its title: what the page is for.
export const settingsCategories = [
  { id: 'daily', label: 'Daily use' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'agents', label: 'Agents & tools' },
  { id: 'connections', label: 'Network & devices' },
  { id: 'privacy', label: 'Privacy & permissions' },
  { id: 'support', label: 'Updates & help' },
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
