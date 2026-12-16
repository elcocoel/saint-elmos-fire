export { StatusBarWidget } from "./StatusBarWidget";
export type {
  StatusBarAction,
  StatusBarListeningPresence,
  StatusBarOperatingStrip,
  StatusBarRows,
  StatusBarWidgetProps,
} from "./StatusBarWidget";

export { ListeningVoicePresence } from "./ListeningVoicePresence";
export type { ListeningVoicePresenceProps } from "./ListeningVoicePresence";

export type {
  ListeningPresenceForm,
  VoiceIdGatePort,
  VoiceIdGateReading,
  VoiceIdGateSnapshot,
  VoiceSignalPort,
  VoiceSignalSnapshot,
} from "./voice-signal-ports";

export { SemanticIcon } from "./SemanticIcon";
export type { SemanticIconName, SemanticIconProps } from "./SemanticIcon";

export { ContextWindowIndicator } from "./ContextWindowIndicator";
export type { ContextWindowIndicatorProps } from "./ContextWindowIndicator";

export { VoiceSignalIndicator } from "./VoiceSignalIndicator";
export type {
  VoiceIdGatePresentation,
  VoiceSignalIndicatorProps,
} from "./VoiceSignalIndicator";

export type { ComposerTarget } from "./composer-target";

export { TextComposerWidget } from "./TextComposerWidget";
export type {
  ComposerAttachmentView,
  ComposerModelFact,
  ComposerSendPresentation,
  ComposerTurnStopControl,
  TextComposerCopy,
  TextComposerWidgetProps,
} from "./TextComposerWidget";

export { VoiceControlsWidget } from "./VoiceControlsWidget";
export type {
  VoiceControlsWidgetProps,
  VoiceIdToggle,
  VoiceModeOption,
  VoiceOrbPresentation,
} from "./VoiceControlsWidget";

export { NavigationBarWidget } from "./NavigationBarWidget";
export type {
  NavigationBarItem,
  NavigationBarWidgetProps,
} from "./NavigationBarWidget";

export { ControlDockWidget } from "./ControlDockWidget";
export type { ControlDockWidgetProps } from "./ControlDockWidget";

export {
  controlDockWidgetDescriptor,
  navigationBarWidgetDescriptor,
  statusBarWidgetDescriptor,
  textComposerWidgetDescriptor,
  voiceControlsWidgetDescriptor,
} from "./descriptors";

export { TopBarWidget } from "./TopBarWidget";
export type { TopBarWidgetProps } from "./TopBarWidget";
export { topBarModuleFamily, topBarControlClass } from "./top-bar-modules";
export type { TopBarModule } from "./top-bar-modules";
