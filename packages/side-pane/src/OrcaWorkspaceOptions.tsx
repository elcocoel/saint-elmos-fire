'use client';

// Orca's Workspace options menu in Fire's side panel (Orca's organization), from the menu Orca's own option table makes
// (packages/orca-sidebar/src/workspace-options.ts): the same options, sections, choices and words as Orca 1.4.310's
// menu (workspace-options-menu-items.tsx), with each value read from Orca. A choice goes to Orca as Orca's own setter
// sends it (the panel's `pick`, through orca.sidebarSettings, the user's own); Orca's per-device fields stay in Fire's
// copy. The look is Fire's.
import { SlidersHorizontal } from '@phosphor-icons/react';
import type { WorkspaceOptionItem, WorkspaceOptionsMenu } from '@elmo/orca-sidebar/generated/organizer';
import { WorkspacePopover } from './WorkspaceSidebarControls';

/** One choice: an option's key and its new value (a choice's id, a toggle's state, a project list, or a card
 *  property's `{ id, checked }` under the key 'cardProperty'). */
export type WorkspaceOptionPick = (key: string, value: unknown) => void;

function Item({ item, pick }: { item: WorkspaceOptionItem; pick: WorkspaceOptionPick }) {
  switch (item.kind) {
    case 'choice':
      return <label className="fm-ws-pref" data-orca-ws-option={item.key} data-orca-ws-value={item.value}>{item.label}
        <select aria-label={item.label} value={item.value} onChange={(event) => pick(item.key, event.target.value)}>
          {item.choices.map((choice) => <option key={choice.id} value={choice.id} title={choice.description}>{choice.label}</option>)}
        </select>
      </label>;
    case 'toggle':
      return <label className="fm-ws-pref" data-orca-ws-option={item.key} data-orca-ws-value={String(item.checked)}
        data-orca-ws-indented={item.indented ? '' : undefined}>
        <input type="checkbox" checked={item.checked} onChange={(event) => pick(item.key, event.target.checked)} /> {item.label}
      </label>;
    case 'projects': {
      const chosen = item.projects.filter((project) => project.checked).map((project) => project.id);
      return <div className="fm-ws-projects" role="group" aria-label={item.label} data-orca-ws-option={item.key}
        data-orca-ws-value={item.valueLabel}>
        <span className="fm-ws-pref">{item.label}: {item.valueLabel}</span>
        {item.projects.map((project) => <label key={project.id} className="fm-ws-pref" data-orca-ws-project={project.id}>
          <input type="checkbox" checked={project.checked} onChange={() => pick(item.key, project.checked
            ? chosen.filter((id) => id !== project.id) : [...chosen, project.id])} /> {project.name}
        </label>)}
        {chosen.length ? <button type="button" className="fm-ws-menu-item" onClick={() => pick(item.key, [])}>Clear</button> : null}
      </div>;
    }
    case 'properties':
      return <div className="fm-ws-projects" role="group" aria-label={item.label} data-orca-ws-option={item.key}
        data-orca-ws-value={item.valueLabel ?? ''}>
        <span className="fm-ws-pref">{item.label}{item.valueLabel ? `: ${item.valueLabel}` : ''}</span>
        {item.detailsRow !== null ? <label className="fm-ws-pref" data-orca-ws-property="detailsRow">
          <input type="checkbox" checked={item.detailsRow} onChange={(event) => pick('detailsRow', event.target.checked)} /> Details row
        </label> : null}
        {item.properties.map((property) => <label key={property.id} className="fm-ws-pref" data-orca-ws-property={property.id}>
          <input type="checkbox" checked={property.checked}
            onChange={(event) => pick('cardProperty', { id: property.id, checked: event.target.checked })} /> {property.label}
        </label>)}
        <label className="fm-ws-pref" data-orca-ws-property="agentModel">
          <input type="checkbox" checked={item.agentModel} onChange={(event) => pick('agentModel', event.target.checked)} /> Agent model
        </label>
        {item.activityLayout ? <label className="fm-ws-pref" data-orca-ws-property="agentActivityLayout">Agent activity layout
          <select aria-label="Agent activity layout" value={item.activityLayout.value}
            onChange={(event) => pick('agentActivityLayout', event.target.value)}>
            {item.activityLayout.choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          </select>
        </label> : null}
      </div>;
  }
}

export function OrcaWorkspaceOptions({ menu, pick, inProjectBand }: {
  menu: WorkspaceOptionsMenu;
  pick: WorkspaceOptionPick;
  inProjectBand: boolean;
}) {
  return (
    <WorkspacePopover label={menu.label} icon={<SlidersHorizontal aria-hidden="true" />} inProjectBand={inProjectBand}>
      {(close) => <div data-orca-ws-options="" data-orca-ws-filters={menu.activeFilterCount}>
        {menu.clearProjectFilter ? <button type="button" className="fm-ws-menu-item" data-orca-ws-option="clearProjectFilter"
          onClick={() => { close(); pick('clearProjectFilter', true); }}>Clear project filter</button> : null}
        {menu.sections.map((section) => <div key={section.section} role="group" aria-label={section.heading ?? undefined}
          data-orca-ws-section={section.section}>
          {section.heading ? <h3 className="fm-section-label">{section.heading}</h3> : null}
          {section.items.map((item) => <Item key={item.key} item={item} pick={pick} />)}
        </div>)}
      </div>}
    </WorkspacePopover>
  );
}
