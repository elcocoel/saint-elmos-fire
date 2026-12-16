// Orca 1.4.255: AgentCatalogRow (enable/default), PermissionAgentMenu (permission choices),
// and ChatBehaviorSetting (queue follow-ups), adapted to Fire's existing launch dialog.
// MIT License, Copyright (c) 2026 Lovecast Inc. See THIRD-PARTY-NOTICES.md.
import { useId } from 'react';
import { CaretDown, Check } from '@phosphor-icons/react';
import type { ComposerSettings, setComposerSetting } from '@elmo/orca-client/orca-composer';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import './launch-defaults.css';

const permissionLabels: Readonly<Record<string, string>> = {
  'default': 'Use default', 'own': 'Use agent settings', 'ask': 'Ask', 'accept-edits': 'Accept edits', 'auto': 'Auto', 'full-access': 'Full access',
};

export function LaunchDefaults({ settings, agent, disabled, onChange, initiallyOpen }: {
  initiallyOpen?: boolean;
  settings: ComposerSettings;
  agent: string | null;
  disabled: boolean;
  onChange: (choice: Parameters<typeof setComposerSetting>[1]) => void;
}) {
  const id = useId();
  const label = agent ? tuiAgentDisplayName(agent) : null;
  return (
    <details className="fm-handoff-field fm-launch-defaults" open={initiallyOpen}>
      <summary className="fm-handoff-label">Launch defaults <CaretDown aria-hidden="true" /></summary>
      {agent && label && settings.permissionModes.length ? (
        <div className="fm-launch-setting" data-surface-human-only="">
          <label htmlFor={id}>Permission mode</label>
          <select id={id} value={settings.permissionChoice ?? settings.permission ?? ''} disabled={disabled}
            onChange={(event) => onChange({ key: 'permission', agent, value: event.currentTarget.value })}>
            {settings.permissionModes.map((mode) => <option key={mode} value={mode}>{permissionLabels[mode]}</option>)}
          </select>
        </div>
      ) : null}
      <label className="fm-launch-setting">
        Queue follow-ups
        <input type="checkbox" role="switch" checked={settings.queueFollowUps} disabled={disabled}
          onChange={(event) => onChange({ key: 'queueFollowUps', value: event.currentTarget.checked })} />
      </label>
      <div className="fm-launch-agents" role="group" aria-label="Enabled agents">
        {settings.agents.map((entry) => {
          const name = tuiAgentDisplayName(entry.id);
          if (!name) return null;
          return (
            <div className="fm-launch-setting" key={entry.id}>
              <label>
                <input type="checkbox" role="switch" checked={entry.enabled} disabled={disabled}
                  onChange={(event) => onChange({ key: 'enabled', agent: entry.id, value: event.currentTarget.checked })} />
                {name}
              </label>
              {entry.enabled ? (
                <button type="button" className="fm-handoff-button fm-launch-agent-default"
                  aria-label={`${name}: ${settings.defaultAgent === entry.id ? 'Clear default agent' : 'Set as default'}`}
                  aria-pressed={settings.defaultAgent === entry.id} disabled={disabled}
                  onClick={() => onChange({ key: 'defaultAgent', agent: entry.id,
                    value: settings.defaultAgent === entry.id ? null : entry.id })}>
                  <Check aria-hidden="true" />Default
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </details>
  );
}
