// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import type { ReactNode } from 'react';
import {
  agentDisplayLabel,
  agentMonogram,
  formatAgentState,
  type AgentEndpoint,
  type AgentView,
} from '@/lib/domain/types';
import {
  ConversationHeaderWidget,
  conversationHeaderWidgetDescriptor,
  type ConversationHeaderParticipant,
} from '@/shared/conversation-widgets';
import { createWidgetRegistry, WidgetDock } from '@/shared/widget-shell';
import { resolveProductionModule } from '@/lib/sovereign-modules';
import type { ConversationHeaderModule } from './conversation-header/conversation-header-module-contract';
import { conversationHeaderModuleFamily } from './conversation-header/conversation-header-module-family';

/**
 * The two Fire bindings into the ONE sovereign conversation header, kept side
 * by side in one file for the same reason `composer-target-bindings.ts` keeps
 * the dock's two: the missing second binding is precisely what makes someone
 * write a second header instead. A room is a conversation with more than one
 * participant, so it gets a binding — never a component.
 *
 * Neither binding may grow behavior. A binding resolves identity and hands the
 * widget participants; everything visual is the widget's.
 */

type Props = {
  agent: AgentView;
  sessionTitle?: string | null;
  module?: ConversationHeaderModule;
  onEditSessionName?: () => void;
  /** Historical surfaces kept model selection in this rail. The control dock
   * moves the same live control into the sovereign text-composer widget. */
  modelControl?: ReactNode;
  /** The wrap door's own affordance — Wave 1A. Rendered beside `modelControl`. */
  wrapControl?: ReactNode;
  /** "Begin isolated work"'s own affordance — Wave 1B. Rendered beside
   * `wrapControl`; optional, ordinary conversations render nothing here. */
  isolateControl?: ReactNode;
};

const CONVERSATION_HEADER_WIDGET_REGISTRY = createWidgetRegistry([
  conversationHeaderWidgetDescriptor,
]);

/** A 1:1 conversation: one participant, and its liveness is the room's. */
export function agentHeaderParticipant(agent: AgentView): ConversationHeaderParticipant {
  return {
    id: agent.endpoint,
    label: agentDisplayLabel(agent),
    monogram: agentMonogram(agent),
    avatarImage: agent.profile?.avatarImage,
    stateLabel: agent.profile ? formatAgentState(agent.state) : 'UNREACHABLE',
  };
}

export function AgentMetaBar({
  agent,
  sessionTitle,
  module: selectedModule,
  onEditSessionName,
  modelControl,
  wrapControl,
  isolateControl,
}: Props) {
  return (
    <ConversationMetaBar
      participants={[agentHeaderParticipant(agent)]}
      sessionTitle={sessionTitle}
      module={selectedModule}
      onEditSessionName={onEditSessionName}
      trailing={isolateControl || wrapControl || modelControl ? (
        <>
          {isolateControl}
          {wrapControl}
          {modelControl}
        </>
      ) : undefined}
    />
  );
}

/**
 * A room: N participants, no single liveness.
 *
 * Identity is resolved through the room's OWN facet join (`labelFor`), never
 * through a roster this door happens to have loaded — a room may hold agents
 * belonging to someone else (ADR-0101 §3), and a participant that cannot be
 * honestly resolved is passed through as `null` so the widget renders it
 * unresolved rather than named from a UUID (Doctrine 1, ADR-0101 §8).
 */
export function roomHeaderParticipants(
  endpoints: readonly AgentEndpoint[],
  labelFor: (endpoint: AgentEndpoint) => string,
  unresolvedLabel: string,
): ConversationHeaderParticipant[] {
  return endpoints.map((endpoint) => {
    const label = labelFor(endpoint);
    const resolved = label !== unresolvedLabel && label.length > 0;
    return {
      id: endpoint,
      label: resolved ? label : null,
      monogram: resolved ? label.slice(0, 2).toUpperCase() : undefined,
    };
  });
}

/** The one header both bindings mount. Never called with an empty roster. */
export function ConversationMetaBar({
  participants,
  sessionTitle,
  module: selectedModule,
  onEditSessionName,
  trailing,
  surface = 'floor',
}: {
  participants: readonly ConversationHeaderParticipant[];
  sessionTitle?: string | null;
  module?: ConversationHeaderModule;
  onEditSessionName?: () => void;
  trailing?: ReactNode;
  surface?: string;
}) {
  const module = selectedModule ?? resolveProductionModule(conversationHeaderModuleFamily);
  return (
    <WidgetDock
      app="fire"
      surface={surface}
      registry={CONVERSATION_HEADER_WIDGET_REGISTRY}
      placements={[{
        id: 'conversation-header',
        bind: () => (
          <ConversationHeaderWidget
            presentation={module.presentation}
            participants={participants}
            sessionTitle={sessionTitle}
            onEditSessionName={onEditSessionName}
            trailing={trailing}
          />
        ),
      }]}
    />
  );
}
