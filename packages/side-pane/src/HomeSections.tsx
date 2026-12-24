'use client';

import { Archive, Bell, BookOpen, Brain, CalendarDots, ChartPieSlice, ChatCircle, ClockCounterClockwise, Cloud, Code,
  Cpu, Desktop, DeviceMobile, Files, Folders, Gauge, Gear, GitBranch, GitDiff, Kanban, Key, Keyboard,
  Lightning, Link, List, ListChecks, MagnifyingGlass, PaperPlaneTilt, Plugs, PuzzlePiece, Shapes, ShieldCheck,
  SquaresFour, TerminalWindow, TreeStructure, Vault, Wrench, type Icon } from '@phosphor-icons/react';
import sectionIconPaths from './section-icon-paths.json';
import { PanelHead } from './PanelHead';
import { PanelBody, PanelSurface } from './panel-parts';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { Tooltip, type TooltipSide } from '@elmo/ui/Tooltip';
import type { TreeChat, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import type { Home, HomeSection } from '@elmo/orca-client/homes';
import { memo, useCallback, useRef, type ComponentType } from 'react';
import type { ListEntity, WorkspaceLocation } from './list-with-details';
import type { TerminalPaneTarget } from './TerminalPane';
import type { SettingsDescription } from './settings-form';

export const WORKSPACE_TREE_VIEW = 'workspace-tree';

export type HomeSectionViewProps = {
  home: Home;
  section: HomeSection;
  windowRows?: () => readonly ListEntity[];
  workspace?: TreeWorkspace;
  startWorkspace?: string;
  workspaceLocations?: readonly WorkspaceLocation[];
  refreshSectionTree?: () => void | Promise<void>;
  centerDetail?: HTMLDivElement | null;
  /** The section fills the main area as a page: it draws its own head and details there. */
  page?: boolean;
  keyboardAction?: { id: string; handled: () => void };
  projectName?: string;
  chatId?: string | null;
  homeChats?: readonly Pick<TreeChat, 'sessionId' | 'title' | 'selectable'>[];
  onOpenChat: (sessionId: string) => void;
  onOpenTerminal?: (target: TerminalPaneTarget) => void;
  /** A file on this machine, by its whole path, in the window's file viewer. */
  onOpenFile?: (path: string) => void;
  onOpenSettings?: (destination: string) => void;
  onCloseSection?: () => void;
  onActivateWorkspace: (workspaceId: string) => void;
};

export function sectionVisible(section: HomeSection, workspace: Pick<TreeWorkspace, 'id' | 'kind' | 'railSsh'> | undefined,
  settings: Readonly<Record<string, boolean>> = {},
): boolean {
  const setting = section.setting;
  if (!(section.railVisible ?? (setting ? settings[setting.key] ?? setting.default : true))) return false;
  const folderWorkspace = workspace?.id.startsWith('folder:') === true;
  const folder = folderWorkspace || workspace?.kind === 'folder';
  switch (section.scope) {
    case 'folder': return folderWorkspace;
    case 'git': return !folder;
    case 'source-control': return !folder || folderWorkspace;
    case 'ssh': return workspace?.railSsh === true;
    default: return true;
  }
}
/** `page`: the section opens as a page over the chats, the panel staying as it is (SectionPage.tsx). `form`: it is only
 *  settings, so Settings draws it from this description as it draws the app's own settings. */
type SectionView = ComponentType<HomeSectionViewProps> & { ownsHeader?: true; centerDetail?: true; centerSurface?: true; page?: true;
  form?: SettingsDescription };
type SectionComponents = Readonly<Partial<Record<string, SectionView>>>;
export type HomeSectionViews = Readonly<Partial<Record<string, SectionComponents>>>;

const glyphs = new Map<string, Icon>([
  ['activity', Bell],
  ['agents', Shapes],
  ['apps', PuzzlePiece],
  ['archive', Archive],
  ['board', Kanban],
  ['book', BookOpen],
  ['branch', GitBranch],
  ['calendar', CalendarDots],
  ['channels', PaperPlaneTilt],
  ['chat', ChatCircle],
  ['checklist', ListChecks],
  ['cloud-session', Cloud],
  ['code', Code],
  ['context', ChartPieSlice],
  ['dashboard', SquaresFour],
  ['diff', GitDiff],
  ['environment', Desktop],
  ['files', Files],
  ['folders', Folders],
  ['help-keys', Keyboard],
  ['history', ClockCounterClockwise],
  ['hook', Lightning],
  ['key', Key],
  ['link', Link],
  ['list', List],
  ['memory', Brain],
  ['model', Cpu],
  ['permissions', ShieldCheck],
  ['phone', DeviceMobile],
  ['plug', Plugs],
  ['search', MagnifyingGlass],
  ['settings', Gear],
  ['terminal', TerminalWindow],
  ['tools', Wrench],
  ['usage', Gauge],
  ['vault', Vault],
  ['workflow', TreeStructure],
]);

export function SectionGlyph({ icon }: { icon: string }) {
  if (Object.hasOwn(sectionIconPaths, icon)) {
    return <svg viewBox="0 0 16 16" width="1em" height="1em" fill="currentColor" aria-hidden="true" focusable="false">
      <path d={sectionIconPaths[icon as keyof typeof sectionIconPaths]} />
    </svg>;
  }
  const Glyph = glyphs.get(icon) ?? SquaresFour;
  return <Glyph aria-hidden="true" focusable="false" />;
}

type HomeSectionButtonProps = {
  section: HomeSection;
  active: boolean;
  onSelect: (section: HomeSection) => void;
  compact?: boolean;
  tooltipSide?: TooltipSide;
};

/** Same button when what it draws is the same: its section's id, label and icon, pressed or not, and the same
 *  handler. The sections are filtered again on every render of the window, so they are compared by what they show. */
export function sameSectionButton(a: HomeSectionButtonProps, b: HomeSectionButtonProps): boolean {
  return a.section.id === b.section.id && a.section.label === b.section.label && a.section.icon === b.section.icon
    && a.active === b.active && a.onSelect === b.onSelect && (a.compact ?? false) === (b.compact ?? false) && a.tooltipSide === b.tooltipSide;
}

/** A rail button. The rails sit in the window's shell, which renders on almost every change in the window (a chat
 *  switch, a fold, a streamed reply's state): memoised, so their buttons and tooltips render only when they change. */
export const HomeSectionButton = memo(function HomeSectionButton({ section, active, onSelect, compact = false, tooltipSide }: HomeSectionButtonProps) {
  const button = (
    <button type="button" className={compact ? 'fm-ws-action' : 'fm-icon'} data-home-section={section.id} data-command="sections.toggle"
      aria-label={section.label} title={tooltipSide ? undefined : section.label} aria-pressed={active}
      onClick={() => onSelect(section)}>
      <SectionGlyph icon={section.icon} />
    </button>
  );
  return tooltipSide ? <Tooltip label={section.label} side={tooltipSide}>{button}</Tooltip> : button;
}, sameSectionButton);

type HomeSectionRailProps = {
  label: string;
  sections: readonly HomeSection[];
  active: HomeSection | undefined;
  onSelect: (section: HomeSection) => void;
  tooltipSide?: TooltipSide;
};

/** Same rail when it draws the same buttons: the sections by what they show, the pressed one by id; the handler is the
 *  latest anyway (the shell filters its sections again on each of its renders). */
export function sameSectionRail(a: HomeSectionRailProps, b: HomeSectionRailProps): boolean {
  return a.label === b.label && a.tooltipSide === b.tooltipSide && a.active?.id === b.active?.id && a.onSelect === b.onSelect
    && a.sections.length === b.sections.length && a.sections.every((section, index) => {
      const other = b.sections[index]!;
      return section.id === other.id && section.label === other.label && section.icon === other.icon;
    });
}

export const HomeSectionRail = memo(function HomeSectionRail({ label, sections, active, onSelect, tooltipSide }: HomeSectionRailProps) {
  // The caller's handler changes on every render; the buttons get one that runs the latest.
  const latest = useRef(onSelect);
  latest.current = onSelect;
  const select = useCallback((section: HomeSection) => latest.current(section), []);
  return (
    <div className="fm-rail-sections" role="group" aria-label={label}>
      {sections.map((section) => (
        <HomeSectionButton key={section.id} section={section} active={active?.id === section.id}
          onSelect={select} tooltipSide={tooltipSide} />
      ))}
    </div>
  );
}, sameSectionRail);

export const UnavailableHomeSection: SectionView = ({ section }) => {
  return <p className="fm-world-note">{section.unavailable}</p>;
};

export type SectionHostProps = HomeSectionViewProps & { view: SectionView };

export function HomeSectionBody({ view: View, ...props }: SectionHostProps) {
  return <PanelBody ownsHeader={View.ownsHeader}><View {...props} /></PanelBody>;
}

export function HomeSectionHost({ contextual, ...props }: SectionHostProps & { contextual?: boolean }) {
  const { home, section } = props;
  return (
    <PanelSurface contextual={contextual} label={`${home.name} · ${section.label}`} home={home.id} section={section.id}>
      {!props.view.ownsHeader && <PanelHead home={home} title={section.label}
        own={<SurfaceHead icon={<SectionGlyph icon={section.headerIcon ?? section.icon} />} title={section.label} />} />}
      <HomeSectionBody {...props} />
    </PanelSurface>
  );
}
