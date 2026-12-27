'use client';

import { useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react';
import { ArrowClockwise, CaretDown, CaretRight, ChatCircle, DotsThree, FileText, Folder, FolderOpen, FunnelSimple,
  GitBranch, ListDashes, MagnifyingGlass, Plus, User, Wrench, X } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { PopupMenu, type PopupMenuItem } from '@elmo/ui/PopupMenu';
import type { Tone } from './list-with-details';
import { treeKey, type TreeIcon, type TreeRow } from './tree';

const icons = { folder: Folder, 'folder-open': FolderOpen, file: FileText, collapse: ListDashes, refresh: ArrowClockwise,
  more: DotsThree, filter: FunnelSimple, search: MagnifyingGlass, clear: X, add: Plus, user: User, message: ChatCircle,
  tool: Wrench, branch: GitBranch };

export function TreeGlyph({ icon, className }: { icon: TreeIcon; className?: string }) {
  const Glyph = icons[icon];
  return <Glyph aria-hidden className={className} />;
}

export function TreeTool({ label, disabled, onClick, children }: {
  label: string; disabled?: boolean; onClick: (event: MouseEvent<HTMLButtonElement>) => void; children: ReactNode;
}) {
  return <button type="button" title={label} aria-label={label} disabled={disabled} className="fm-ws-action" onClick={onClick}>{children}</button>;
}

export type TreeToolSpec = { id: string; label: string; icon: TreeIcon };
type TreeToolsProps = { tools?: readonly TreeToolSpec[]; run?: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  disabled?: (id: string) => boolean };

/** The tools of a tree's head, in the panel's head or a page's. */
export function TreeTools({ tools, run, disabled }: TreeToolsProps) {
  return <>{tools?.map(({ id, label, icon }) => <TreeTool key={id} label={label} disabled={disabled?.(id)}
    onClick={(event) => run?.(id, event)}><TreeGlyph icon={icon} /></TreeTool>)}</>;
}

export function TreeHeader({ title, subtitle, ...tools }: TreeToolsProps & { title: string; subtitle?: string }) {
  return <div className="fm-explorer-head">
    {subtitle ? <div className="fm-tree-root-summary">
      <h3 title={title}>{title}</h3><small>{subtitle}</small>
    </div> : <h3 title={title}>{title}</h3>}
    <TreeTools {...tools} />
  </div>;
}

export function TreePicker({ label, value, choices, onChange }: {
  label: string; value: string; choices: readonly { value: string; label: string }[]; onChange: (value: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const current = choices.find(choice => choice.value === value);
  return <div className="fm-explorer-scope">
    <span>{label}</span>
    <button type="button" className="fm-picker-trigger" aria-haspopup="menu" aria-expanded={!!anchor}
      aria-label={current ? label + ', ' + current.label : label}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <span className="fm-picker-trigger-label">{current?.label}</span>
      <CaretDown className="fm-picker-chevron" aria-hidden />
    </button>
    {anchor && <PopupMenu anchor={anchor} label={label} singleChoice close={() => setAnchor(null)}
      items={choices.map(choice => ({
        key: choice.value, label: choice.label, checked: choice.value === value, action: () => {
          onChange(choice.value);
          anchor.focus({ preventScroll: true });
        },
      }))} />}
  </div>;
}

export type TreeQuerySpec = { id: string; label?: string; placeholder: string; clear: string; icon: TreeIcon };
export function TreeQuery({ modes, mode, modesLabel, onMode, input, value, onChange, onEnter, children }: {
  modes: readonly TreeQuerySpec[]; mode: TreeQuerySpec; modesLabel?: string; onMode?: (id: string) => void;
  input: Ref<HTMLInputElement>; value: string; onChange: (value: string) => void; onEnter?: () => void; children?: ReactNode;
}) {
  return <div className="fm-explorer-search">
    {modes.length > 1 && <div className="fm-explorer-switch" role="group" aria-label={modesLabel}>
      {modes.map(item => <button key={item.id} type="button" aria-pressed={mode.id === item.id}
        onClick={() => onMode?.(item.id)}>{item.label}</button>)}
    </div>}
    <div className="fm-world-toolbar fm-explorer-input">
      <label><TreeGlyph icon={mode.icon} />
        <input ref={input} type="search" aria-label={mode.placeholder} placeholder={mode.placeholder}
          maxLength={2000} value={value} onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') onChange('');
            if (event.key === 'Enter') onEnter?.();
          }} />
      </label>
      {value && <TreeTool label={mode.clear} onClick={event => {
        onChange('');
        event.currentTarget.parentElement?.querySelector('input')?.focus();
      }}><TreeGlyph icon="clear" /></TreeTool>}
    </div>
    {children}
  </div>;
}

export function TreeNotice({ children, status }: { children: ReactNode; status?: boolean }) {
  return <p className="fm-explorer-empty" role={status ? 'status' : undefined}>{children}</p>;
}

type TreeButtonProps = ComponentPropsWithoutRef<'button'> & Record<`data-${string}`, unknown>;
export type TreeRowPresentation = {
  label: ReactNode; caption?: string; captionMark?: string; title?: string; icon?: TreeIcon; glyph?: ReactNode; mark?: { label: string; text: string };
  dot?: { label: string; tone: Tone };
  selected?: boolean; current?: boolean; onPath?: boolean; tag?: string; tagMark?: boolean; indent?: number; button?: TreeButtonProps;
  actions?: ReactNode;
  /** Pressing the row does nothing: it is drawn as a row, not as a button. */
  still?: boolean;
};

export function TreeNodes<T>({ rows, present, states, choose, toggle, activateKey, onMenu, legacy, toggleOnChevron }: {
  rows: readonly TreeRow<T>[]; present: (row: TreeRow<T>) => TreeRowPresentation;
  states: { emptyBranch: string; unavailableBranch?: string };
  choose: (row: TreeRow<T>, event: MouseEvent<HTMLButtonElement>) => void;
  toggle: (key: string) => void;
  activateKey?: (row: TreeRow<T>, event: KeyboardEvent<HTMLButtonElement>) => boolean;
  onMenu?: (row: TreeRow<T>, event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => void;
  legacy?: boolean; toggleOnChevron?: boolean;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const [focused, setFocused] = useState<string>();
  const tabStop = rows.some(row => row.key === focused) ? focused : rows[0]?.key;
  return <>{rows.map(row => {
    const { key, depth, branch, open, childState } = row;
    const { label, caption, captionMark, title, icon, glyph, mark, dot, selected, current, onPath, tag, tagMark, indent, button, actions, still } = present(row);
    const Row = (still ? 'div' : 'button') as 'button';
    const control = <Row {...button} ref={node => { if (node) refs.current.set(key, node); else refs.current.delete(key); }}
        type={still ? undefined : 'button'} className="fm-world-row fm-explorer-row" data-selected={selected || undefined} data-tree-path={onPath || undefined} data-still={still || undefined}
        tabIndex={legacy ? undefined : key === tabStop ? 0 : -1} onFocus={legacy ? undefined : () => setFocused(key)}
        role={legacy ? undefined : 'treeitem'} aria-level={legacy ? undefined : depth + 1}
        aria-selected={legacy ? undefined : !!selected} aria-current={current || undefined} aria-expanded={branch ? open : undefined}
        title={title} style={{ paddingInlineStart: `calc(var(--space-2) + ${indent ?? depth} * var(--space-3))` }}
        onClick={still ? undefined : event => {
          if (toggleOnChevron && branch && (event.target as Element).closest('.fm-explorer-chevron')) toggle(key);
          else choose(row, event);
        }} {...onMenu ? FINGER_HOLD : undefined} onContextMenu={onMenu ? event => onMenu(row, event) : undefined}
        onKeyDown={event => {
          if (onMenu && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
            onMenu(row, event);
            return;
          }
          if (activateKey?.(row, event)) return;
          if (legacy && (event.key === 'Home' || event.key === 'End')) return;
          const action = treeKey(rows, key, event.key, { enterChild: !legacy });
          if (!action) return;
          if (action.toggle) toggle(action.toggle);
          if (action.focus) refs.current.get(action.focus)?.focus();
          event.preventDefault();
        }}>
        <i className="fm-explorer-chevron" aria-hidden="true">{branch && <CaretRight />}</i>
        {dot ? <i className="fm-tree-dot" role="img" aria-label={dot.label} title={dot.label} data-tone={dot.tone} />
          : glyph ?? (icon && <TreeGlyph icon={icon} />)}
        <span>{tag && (tagMark ? <code className="fm-tree-tag">{tag} </code> : <b className="fm-tree-tag">[{tag}] </b>)}{label}{caption &&
          <small>{captionMark ? <code aria-label={captionMark + ' ' + caption}>{caption}</code> : caption}</small>}</span>
        {mark && <abbr title={mark.label} aria-label={mark.label}>{mark.text}</abbr>}
      </Row>;
    return <div key={key} role={legacy ? undefined : 'presentation'}>
      {actions ? <div className="fm-tree-action-row">{control}{actions}</div> : control}
      {childState === 'empty' && <TreeNotice>{states.emptyBranch}</TreeNotice>}
      {childState === 'unavailable' && states.unavailableBranch && <TreeNotice>{states.unavailableBranch}</TreeNotice>}
    </div>;
  })}</>;
}

export type TreeMenuItem = PopupMenuItem;
export type TreeMenuState = { x: number; y: number; anchor: HTMLElement; label: string; items: TreeMenuItem[] };

export function treeMenuAt(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, label: string, items: TreeMenuItem[]): TreeMenuState {
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  const rect = anchor.getBoundingClientRect();
  const x = 'clientX' in event && event.type === 'contextmenu' && event.clientX ? event.clientX : rect.left;
  const y = 'clientY' in event && event.type === 'contextmenu' && event.clientY ? event.clientY : rect.bottom;
  return { anchor, label, items, x, y };
}

export function TreeMenu({ menu, close }: { menu: TreeMenuState; close: () => void }) {
  const { anchor, x, y, label, items } = menu;
  return <PopupMenu anchor={anchor} point={{ x, y }} label={label} items={items} close={close} />;
}
