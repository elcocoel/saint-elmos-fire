import type { ReactNode } from "react";
import { SemanticIcon } from "./SemanticIcon";
import { topBarControlClass } from "./top-bar-modules";

export type TopBarWidgetProps = {
  navigation?: ReactNode;
  versionPicker?: ReactNode;
  conversationIdentity?: Readonly<{ agentLabel: string; sessionTitle: string }> | null;
  rendererControls?: ReactNode;
  onSearch?: () => void;
  onToggleAppearance?: () => void;
  mode?: string;
  settingsControl?: ReactNode;
  accountControl?: ReactNode;
  searchOverlay?: ReactNode;
};

/** App-wide presentation; the door supplies its already-bound controls and actions. */
export function TopBarWidget(view: TopBarWidgetProps) {
  return (
    <header className="compact-app-header sticky top-0 z-30 flex-none border-b border-[var(--border-subtle)] bg-[var(--surface-card)] transition-colors">
      <div className="compact-app-header-row flex h-11 items-center justify-between gap-4 px-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="brand-fire" role="img" aria-label="Saint Elmo's Fire" />
          {view.navigation}
          {view.versionPicker}
          {view.conversationIdentity && (
            <div className="min-w-0 border-l border-[var(--border-subtle)] pl-3"
              aria-label={`Current conversation: ${view.conversationIdentity.agentLabel}, ${view.conversationIdentity.sessionTitle}`}>
              <p className="truncate font-display text-xs font-medium text-[var(--text-primary)]">{view.conversationIdentity.agentLabel}</p>
              <p className="truncate font-body text-label text-[var(--text-tertiary)]">{view.conversationIdentity.sessionTitle}</p>
            </div>
          )}
        </div>
        <div className="flex flex-none items-center gap-2">
          {view.rendererControls}
          {view.onSearch && <button type="button" onClick={view.onSearch}
            className={`${topBarControlClass} compact-search-control`} title="Search" aria-label="Search">
            <SemanticIcon name="search" />
          </button>}
          {view.onToggleAppearance && <button type="button" onClick={view.onToggleAppearance}
            className={topBarControlClass} title="Toggle light / dark" aria-label="Toggle light or dark appearance">
            <SemanticIcon name={view.mode === 'dark' ? 'theme-light' : 'theme-dark'} />
          </button>}
          {view.settingsControl}
          {view.accountControl}
        </div>
      </div>
      {view.searchOverlay}
    </header>
  );
}
