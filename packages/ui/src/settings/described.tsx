// A settings page as data: its groups and their rows, drawn with the standard parts (./parts.tsx). What a page has
// that is truly its own (the themes, a font's preview) is one `own` piece among its rows.
import { Fragment, type MouseEvent, type ReactNode } from 'react';
import {
  SettingsButton, SettingsChoice, SettingsControls, SettingsFold, SettingsList, SettingsNumber, SettingsOpen, SettingsPage, SettingsPicker, SettingsRow,
  SettingsSlider, SettingsSwitch, SettingsSwitchRow, SettingsText, SettingsValue, type SettingsOption,
} from './parts';

type Press = MouseEvent<HTMLButtonElement>;
/** `data-*` hooks a row's control carries. */
type Data = { [key: `data-${string}`]: string | undefined };
type Action = {
  /** The button's verb. */
  verb: ReactNode; icon?: ReactNode;
  /** The whole action's name, when the verb and the row don't say it. */
  called?: string;
  run: (event: Press) => void; off?: boolean; busy?: boolean; tone?: 'primary' | 'danger'; expanded?: boolean; menu?: boolean; trusted?: boolean; userOnly?: boolean;
  data?: Data;
};
type Common = {
  id?: string; name: string; help?: ReactNode; mark?: ReactNode; lead?: ReactNode;
  /** What the control is called when it differs from the row's name. */
  called?: string;
  /** Only the user changes it. */
  userOnly?: boolean;
  /** Shown, but it can't change now. */
  off?: boolean;
};

/** One row of a page, by what kind of setting it is. */
export type SettingRow =
  | Common & { kind: 'switch'; on: boolean; busy?: boolean; focus?: boolean; set: (on: boolean, event: Press) => void }
  | Common & { kind: 'choice'; value: string | null | undefined; options: readonly SettingsOption[]; unavailable?: readonly string[]; set: (value: string, event: Press) => void }
  | Common & { kind: 'picker'; value: string | null | undefined; options: readonly (SettingsOption & { off?: boolean })[]; search?: string;
    /** What it shows when the value is none of the options. */
    shown?: string; set: (value: string) => void }
  | Common & { kind: 'number'; value: number | null | undefined; min?: number; max?: number; step?: number; unit?: ReactNode; empty?: string; set: (value: number | null) => void }
  | Common & { kind: 'range'; value: number; min: number; max: number; step?: number; text?: string; set: (value: number) => void; done?: () => void }
  | Common & { kind: 'text'; value: string; empty?: string; max?: number; code?: boolean; set: (value: string) => void | boolean | Promise<boolean | void>;
    parse?: (text: string) => string | undefined; live?: (text: string) => void; leave?: () => void }
  | Common & { kind: 'list'; items: readonly string[]; empty?: string; set: (items: string[], trigger: HTMLElement) => void }
  | Common & { kind: 'action' } & Action
  | Common & { kind: 'actions'; actions: readonly (Action | false | undefined)[] }
  | Common & { kind: 'status'; value?: ReactNode; code?: boolean }
  /** A setting with a page of its own: its value and the way in, and its switch when it can be turned off from here. */
  | Common & { kind: 'open'; value?: ReactNode; open: (trigger: HTMLElement) => void; toggle?: { on: boolean; busy?: boolean; set: (on: boolean, event: Press) => void } }
  | Common & { kind: 'control'; stack?: boolean;
    /** The row's own control, inside the standard row. */
    control: ReactNode | ((ids: { labelId: string; helpId?: string }) => ReactNode) }
  | { kind: 'fold'; id?: string; name: string; help?: ReactNode; value?: ReactNode; userOnly?: boolean; open?: boolean; onOpen?: (open: boolean) => void; rows: Rows }
  | { kind: 'own'; id: string; piece: ReactNode };

export type Rows = readonly (SettingRow | false | null | undefined | '')[];
export type SettingGroup = { id?: string; title?: string; help?: ReactNode; userOnly?: boolean; rows: Rows; after?: ReactNode; actions?: ReactNode };

const button = (action: Action, key?: number) => <SettingsButton {...action.data} key={key} icon={action.icon} label={action.called} tone={action.tone} disabled={action.off}
  busy={action.busy} expanded={action.expanded} menu={action.menu} trusted={action.trusted} humanOnly={action.userOnly} onClick={action.run}>{action.verb}</SettingsButton>;

function Row({ row }: { row: SettingRow }) {
  if (row.kind === 'own') return <>{row.piece}</>;
  if (row.kind === 'fold') return <SettingsFold label={row.name} description={row.help} value={row.value} open={row.open} onToggle={row.onOpen}
    humanOnly={row.userOnly} data-setting={row.id}><SettingsRows rows={row.rows} /></SettingsFold>;
  const { name, help, off } = row, called = row.called ?? name;
  if (row.kind === 'switch') return <SettingsSwitchRow label={name} name={row.called} description={help} mark={row.mark} humanOnly={row.userOnly}
    checked={row.on} disabled={off} busy={row.busy} focus={row.focus} onToggle={event => row.set(!row.on, event)} data-setting={row.id} />;
  return <SettingsRow label={name} description={help} mark={row.mark} lead={row.lead} humanOnly={row.userOnly} data-setting={row.id}
    stack={row.kind === 'list' || row.kind === 'control' && row.stack}>{ids => {
      const names = { label: called, describedBy: ids.helpId };
      switch (row.kind) {
        case 'choice': return <SettingsChoice labelledBy={ids.labelId} value={row.value} options={row.options} disabled={off} unavailable={row.unavailable} onChange={row.set} />;
        case 'picker': return <SettingsPicker {...names} display={row.options.find(option => option.value === row.value)?.label ?? row.shown ?? ''} editable={!off}
          searchLabel={row.search} options={row.options.map(option => ({ label: option.label, disabled: option.off, checked: option.value === row.value, action: () => row.set(option.value) }))} />;
        case 'number': return <SettingsNumber {...names} value={row.value} min={row.min} max={row.max} step={row.step} unit={row.unit} empty={row.empty} disabled={off} save={row.set} />;
        case 'range': return <SettingsSlider {...names} value={row.value} min={row.min} max={row.max} step={row.step} text={row.text} disabled={off} onChange={row.set} onCommit={row.done} />;
        case 'text': return <SettingsText {...names} value={row.value} placeholder={row.empty} maxLength={row.max} spellCheck={row.code ? false : undefined} disabled={off}
          save={row.set} parse={row.parse} live={row.live} leave={row.leave} />;
        case 'list': return <SettingsList {...names} items={row.items} empty={row.empty} enabled={!off} edit={row.set} />;
        case 'action': return button(row);
        case 'actions': return <SettingsControls label={called}>{row.actions.map((action, index) => action && button(action, index))}</SettingsControls>;
        case 'status': return row.value ? <SettingsValue labelledBy={ids.labelId} code={row.code}>{row.value}</SettingsValue> : null;
        case 'open': {
          const way = <SettingsOpen {...names} value={row.value} onOpen={row.open} />;
          return row.toggle ? <SettingsControls>{way}<SettingsSwitch label={called} checked={row.toggle.on} busy={row.toggle.busy} disabled={off}
            onToggle={event => row.toggle!.set(!row.toggle!.on, event)} /></SettingsControls> : way;
        }
        case 'control': return typeof row.control === 'function' ? row.control(ids) : row.control;
      }
    }}</SettingsRow>;
}

/** Rows as data, inside a card or a fold. */
export function SettingsRows({ rows }: { rows: Rows }) {
  return <>{rows.map((row, index) => row && <Fragment key={row.id ?? ('name' in row ? row.name : index)}><Row row={row} /></Fragment>)}</>;
}

/** Groups as data: each a section of the page with its rows in one card. A group without rows isn't there. */
export function SettingsGroups({ groups }: { groups: readonly (SettingGroup | false | null | undefined)[] }) {
  return <>{groups.map((group, index) => group && group.rows.some(Boolean) && <SettingsPage key={group.id ?? group.title ?? index} data-settings-group={group.id} title={group.title}
    description={group.help} humanOnly={group.userOnly} actions={group.actions} footer={group.after} card><SettingsRows rows={group.rows} /></SettingsPage>)}</>;
}
