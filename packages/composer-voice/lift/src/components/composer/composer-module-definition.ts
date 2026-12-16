// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { defineSovereignModuleFamily } from '../../lib/sovereign-modules.ts';
import type { ComposerModule } from './composer-module-contract';

export const COMPOSER_PRODUCTION_MODULE_ID = 'candidate';

export function defineComposerModuleFamily<
  const TModules extends Readonly<Record<string, ComposerModule>>,
>(modules: TModules) {
  return defineSovereignModuleFamily({
    id: 'control-dock/composer',
    production: COMPOSER_PRODUCTION_MODULE_ID,
    modules,
  });
}
