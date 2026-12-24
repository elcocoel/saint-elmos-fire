// Fire's settings screens in the made-up world of settings_standard_world.ts, each by its address:
//   #fire                      the Settings window
//   #panel/<app>/<section>     an app's form in the side panel
//   #bot/<page>                a bot's settings in its panel
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { answerFromTheWorld, descriptions, homes, notificationSettings, project, shellWithEverything, treeBot } from './settings_standard_world';

answerFromTheWorld();
shellWithEverything();
const meta = document.createElement('meta');
meta.name = 'fire-notifications';
meta.content = 'available';
document.head.append(meta);

const { bootFireWindow } = await import('@elmo/composer-voice/fire-window');
await import('@elmo/side-pane/list-with-details.css');
bootFireWindow();
const { FireSettings } = await import('@elmo/fire-floor/appearance/FireSettings');
const { SettingsFormView } = await import('@elmo/side-pane/SettingsFormView');
const { asCategories, useAppSettingsDescription } = await import('@elmo/side-pane/app-settings-form');
const { BotSettingsView } = await import('@elmo/side-pane/bot-page/settings/BotSettingsView');
const { openBotSettings, useBotSettingsPlace } = await import('@elmo/orca-client/bot-settings');

const refresh = async () => {};
const notifications = { settings: notificationSettings, loadError: false, update: async () => {}, upload: async () => {}, test: async () => ({ active: true }),
  recent: [], address: (notice: unknown) => notice } as never;

function Fire() {
  const [open, setOpen] = useState(true);
  const [duplicatePins, setDuplicatePins] = useState(false);
  const [organizer, setOrganizer] = useState<'orca' | 'fire'>('orca');
  const sidebar = { duplicatePins, setDuplicatePins, organizer, setOrganizer };
  return <FireSettings open={open} setOpen={setOpen} rail={{ homes, refresh, workspacePreferences: sidebar }} notifications={notifications}
    workspaceSettings={{ ...sidebar, projects: [project as never], selectedRepo: 'example', workspace: 'workspace-one', renameProject: async () => true }}
    chatItems={[{ kind: 'message', role: 'user', text: 'Which files changed?' }, { kind: 'message', role: 'assistant', text: 'Two of them.' }] as never} />;
}

function Panel({ app, section }: { app: string; section: string }) {
  const description = descriptions.find(item => item.home === app && item.section === section)!;
  const { description: spec } = useAppSettingsDescription(app, description, true);
  const [center, setCenter] = useState<HTMLElement | null>(null);
  return <div className="fm-shell" data-standalone-panel="" data-sheet="open" style={{ display: 'flex', height: '100vh' }}>
    <div className="fm-sidebar" style={{ width: 300, flex: 'none', overflow: 'auto' }}>
      {spec && <SettingsFormView home={homes.find(home => home.id === app)!} centerDetail={center}
        workspace={{ id: `${app}~user`, name: 'main' } as never}
        description={description.fieldsFrom === 'app' ? asCategories(spec) : spec} />}
    </div>
    <main ref={setCenter} style={{ flex: 1, minWidth: 0, display: 'flex' }} />
  </div>;
}

function Bot({ page }: { page: string }) {
  const place = useBotSettingsPlace(treeBot.id);
  return <div className="fm-shell" data-standalone-panel="" data-sheet="open"><div className="fm-sidebar" style={{ width: 340, height: '100vh', display: 'flex', flexDirection: 'column' }}>
    {place && <BotSettingsView bot={treeBot} place={place} revision={page} />}</div></div>;
}

const [view, one, two] = location.hash.slice(1).split('/');
if (view === 'bot') openBotSettings(treeBot.id, one);
createRoot(document.getElementById('root')!).render(view === 'panel' ? <Panel app={one!} section={two!} />
  : view === 'bot' ? <Bot page={one!} /> : <Fire />);
