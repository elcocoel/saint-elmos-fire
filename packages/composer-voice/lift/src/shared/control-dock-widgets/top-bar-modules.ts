import { createElement, type ReactNode } from "react";
import { defineSovereignModuleFamily } from "../../lib/sovereign-modules";
import { TopBarWidget, type TopBarWidgetProps } from "./TopBarWidget";

export const topBarControlClass = 'compact-app-control inline-flex items-center justify-center rounded-sm text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]';
export type TopBarModule = Readonly<{
  label: string;
  showConversationIdentity: boolean;
  render: (view: TopBarWidgetProps) => ReactNode;
}>;
export function defineTopBarModuleFamily<const T extends Readonly<Record<string, { showConversationIdentity: boolean }>>>(modules: T) {
  return defineSovereignModuleFamily({ id: 'app/top-bar', production: 'incumbent', modules });
}
export const topBarModuleFamily = defineTopBarModuleFamily({
  incumbent: Object.freeze({ label: 'Incumbent', showConversationIdentity: false,
    render: (view: TopBarWidgetProps) => createElement(TopBarWidget, view) }),
});
