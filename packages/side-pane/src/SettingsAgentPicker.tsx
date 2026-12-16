'use client';

import { CaretDown, Check } from '@phosphor-icons/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '@elmo/ui/dismiss';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { EffortSegments, ModelChoiceList } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import type { SettingReading } from './settings-form';

export function SettingsAgentPicker({ label, id, current, catalog, enabled, onSave }: {
  label: string; id: string; current: string[]; catalog: SettingReading['agentPicker']; enabled: boolean;
  onSave: (selection: string[], trigger: HTMLElement) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<string[]>();
  const [above, setAbove] = useState(false);
  const effortLabel = useId();
  const options = catalog?.agents ?? [];
  const getAgent = (agent: string) => options.find(option => option.id === (agent === 'default' ? catalog?.defaultAgent : agent));
  const savedAgent = getAgent(current[0]);
  const savedModel = savedAgent?.models.find(model => model.value === (current[1] || savedAgent.defaultModel));
  const savedEffort = savedModel?.efforts.find(level => level.value === (current[2] || savedModel.defaultEffort));
  const summary = [savedModel?.label ?? current[1], savedAgent?.label ?? (current[0] === 'default' ? 'Same as default' : current[0]),
    savedEffort?.label].filter(Boolean).join(' · ');
  const agent = draft && getAgent(draft[0]);
  const model = draft && agent?.models.find(item => item.value === (draft[1] || agent.defaultModel));
  const changed = draft?.some((item, index) => item !== current[index]);
  const open = draft !== undefined;
  const close = () => { setDraft(undefined); trigger.current?.focus({ preventScroll: true }); };
  useDismiss(open, reason => { if (reason === 'escape') close(); else setDraft(undefined); }, [panel, trigger]);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const rect = trigger.current.getBoundingClientRect();
    setAbove(window.innerHeight - rect.bottom < panel.current.offsetHeight && rect.top > panel.current.offsetHeight);
    panel.current.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [open]);

  function chooseAgent(selected: string) {
    const next = getAgent(selected);
    setDraft([selected, next?.savedModel ?? '', next?.savedEffort ?? '']);
  }

  return <div className="fm-settings-agent">
    <button type="button" ref={trigger} id={id} className="fm-picker-trigger" aria-label={label}
      aria-haspopup="dialog" aria-expanded={!!draft} disabled={!enabled || !options.length} onClick={() => {
        if (draft) close(); else setDraft([...current]);
      }}>
      <AgentIcon agent={savedAgent?.id ?? catalog?.defaultAgent} />
      <span className="fm-picker-trigger-label">{summary}</span><CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {draft && <div ref={panel} className="fm-popover fm-settings-agent-popover" data-above={above || undefined}
      role="dialog" aria-label={label}>
      <div className="fm-settings-agent-list" role="radiogroup" aria-label="Agents">
        {[{ id: 'default', label: 'Same as default' }, ...options].map(option =>
          <button key={option.id} type="button" role="radio" aria-checked={draft[0] === option.id}
            className="fm-overlay-item" onClick={() => chooseAgent(option.id)}>
            <AgentIcon agent={option.id === 'default' ? catalog?.defaultAgent : option.id} />
            <span className="fm-overlay-item-name">{option.label}</span>{draft[0] === option.id && <Check aria-hidden />}
          </button>)}
      </div>
      <div className="fm-settings-agent-model">
        {agent && agent.models.length > 0 && <div className="fm-settings-agent-model-list">
          <ModelChoiceList current={draft[1]} models={[
            { id: '', label: 'Agent default' }, ...agent.models.map(item => ({ id: item.value, label: item.label })),
          ]} onChoose={value => setDraft([draft[0], value, ''])} />
        </div>}
        {!!model?.efforts.length && <div className="fm-settings-agent-effort">
          <span id={effortLabel}>Reasoning effort</span>
          <EffortSegments labelledBy={effortLabel} current={draft[2]} efforts={[
            { value: '', label: 'Default' }, ...model.efforts,
          ]} onChoose={value => setDraft([draft[0], draft[1], value])} />
        </div>}
      </div>
      <footer className="fm-settings-agent-actions">
        <button className="fm-overlay-control" type="button" onClick={close}>Cancel</button>
        <button className="fm-overlay-control fm-overlay-control--primary" type="button" disabled={!changed || !agent}
          onClick={() => { if (trigger.current) onSave(draft, trigger.current); close(); }}>Save</button>
      </footer>
    </div>}
  </div>;
}
