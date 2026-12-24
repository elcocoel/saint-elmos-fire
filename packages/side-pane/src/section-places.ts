import type { HomeSection } from '@elmo/orca-client/homes';

/** Where a connected app's pages stand, from what its bridge declares (`placement`). One rule
 *  for every app: this file and the shell name none. */
export type SectionPlaces = Readonly<{
  /** Above the app logos: the app's search, for an app that keeps it there. */
  top: readonly HomeSection[];
  /** The left strip, under the app logos: pages about the whole app. */
  left: readonly HomeSection[];
  /** The strip beside the chats: what belongs to the open chat or its folder. */
  right: readonly HomeSection[];
  /** The app's pages in Settings: set once and forgotten. */
  settings: readonly HomeSection[];
  header?: HomeSection;
  footer?: HomeSection;
}>;

/** The panel's own view, `workspace-tree` in HomeSections. */
const TREE = 'workspace-tree';

/** A page that only says it can't be used here stands last in its place. */
const lastWhenUnavailable = (sections: readonly HomeSection[]) =>
  [...sections.filter(section => !section.unavailable), ...sections.filter(section => section.unavailable)];

/** `door.settings`: this window has Fire's Settings. Without them those pages stay on the left strip, so none is lost. */
export function sectionPlaces(sections: readonly HomeSection[], door: { settings: boolean }): SectionPlaces {
  // The app's logo opens its chat panel, so a section that is the panel has no button. One that opens it with the filter ready does.
  const isPanel = (section: HomeSection) => section.view === TREE && !section.filter;
  const at = (place: HomeSection['placement']) => sections.filter(section => !isPanel(section) && (section.placement ?? 'left') === place);
  const settings = at('settings');
  return {
    top: at('top'),
    left: lastWhenUnavailable(door.settings ? at('left') : [...at('left'), ...settings]),
    right: lastWhenUnavailable(at('right')),
    settings: door.settings ? lastWhenUnavailable(settings) : [],
    header: at('project-header')[0],
    footer: at('project-footer')[0],
  };
}

/** A section's page in Settings, as an app page there is named (`app:<app>:<page>`); the prefix keeps it apart from the
 *  app's own pages, whose ids are the app's. */
export const SECTION_PAGE = '@section-';
export const sectionSettingsPage = (home: string, section: string) => `app:${home}:${SECTION_PAGE}${section}`;
