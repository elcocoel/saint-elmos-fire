// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { CandidateStatusBarModule } from './CandidateStatusBarModule.ts';
import { CandidateV2StatusBarModule } from './CandidateV2StatusBarModule.ts';
import { defineStatusBarModuleFamily } from './status-bar-module-definition.ts';
import { IncumbentStatusBarModule } from './IncumbentStatusBarModule.ts';
import { ListeningPresenceStatusBarModule } from './ListeningPresenceStatusBarModule.ts';
import { ListeningPresenceThreadStatusBarModule } from './ListeningPresenceThreadStatusBarModule.ts';
import { ListeningPresenceArrayStatusBarModule } from './ListeningPresenceArrayStatusBarModule.ts';
import { ListeningPresenceFlowStatusBarModule } from './ListeningPresenceFlowStatusBarModule.ts';

export const statusBarModuleFamily = defineStatusBarModuleFamily({
  incumbent: IncumbentStatusBarModule,
  candidate: CandidateStatusBarModule,
  'candidate-v2': CandidateV2StatusBarModule,
  'listening-presence': ListeningPresenceStatusBarModule,
  'listening-presence-thread': ListeningPresenceThreadStatusBarModule,
  'listening-presence-array': ListeningPresenceArrayStatusBarModule,
  'listening-presence-flow': ListeningPresenceFlowStatusBarModule,
});
