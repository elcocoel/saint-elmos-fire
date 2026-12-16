// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { defineSovereignModuleFamily } from '../../lib/sovereign-modules.ts';
import type { StatusBarModule } from './status-bar-module-contract';

export const STATUS_BAR_PRODUCTION_MODULE_ID = 'listening-presence-flow';

export function defineStatusBarModuleFamily<
  const TModules extends Readonly<Record<string, StatusBarModule>>,
>(modules: TModules) {
  return defineSovereignModuleFamily({
    id: 'control-dock/status-bar',
    production: STATUS_BAR_PRODUCTION_MODULE_ID,
    modules,
  });
}
