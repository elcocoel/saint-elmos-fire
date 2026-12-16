// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { CandidateComposerModule } from './CandidateComposerModule.ts';
import { defineComposerModuleFamily } from './composer-module-definition.ts';
import { IncumbentComposerModule } from './IncumbentComposerModule.ts';

export const composerModuleFamily = defineComposerModuleFamily({
  incumbent: IncumbentComposerModule,
  candidate: CandidateComposerModule,
});
