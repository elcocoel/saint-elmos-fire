// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/messages/rows/NativeChatAgentMessageCard.tsx (a message from another
//     agent, or a creation fact, as a full-width bordered card: the sender's avatar, the heading, the sender
//     names, a caret; the whole header toggles the folded body)
//   src/renderer/src/components/native-chat/messages/agent-senders/NativeChatAgentMessageSenders.tsx (compact:
//     up to three names, comma separated, each truncated, then "+N"; "an agent" when none is named)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Draws the OrcaAgentMessage read in ../../shared/agent-message-presentation.ts; no i18n, store or window.api.
//   - The avatar is Orca's provider logo (AgentIcon; was Fire's agentGlyph) for the sender's saved kind, without Orca's
//     live state dot (that needs Orca's agent status). Sender names are text: opening the sender's chat
//     needs Orca's tabs.
//   - The copy button and the timestamp are dropped; the body's open state is local (Orca's disclosure store),
//     without the expand animation. Image attachments: the host passes Orca's image strip
//     as `media`, drawn at the top of the body as Orca draws NativeChatImageAttachments there.
//   - A message Orca wrote itself (`message.host`: an automation's run, a connector's delivery) wears its mark in
//     place of the agent's logo and names its automation or place where the senders go; a connector's words show
//     open, as Orca shows them on the person's row (host-message-kind.ts).
//   - The body is plain pre-wrap text unless the caller passes `renderBody` (the integrator passes Fire's
//     MarkdownView); Orca renders NativeChatMarkdown. Phosphor CaretDown for lucide's ChevronDown;
//     fm-agent-card-* classes, styles in ../../native-chat-notices.css with Fire's tokens.
'use client';

import { TranscriptBox } from './TranscriptBox';
import { chatTitleText } from '@elmo/orca-client/chat-title';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';

import { Fragment, useId, useState, type ReactNode } from 'react';
import {
  CaretDown, ChatCircleDots, Clock, DiscordLogo, GithubLogo, GoogleLogo, Hourglass, Lightning, ListChecks, Play,
  SlackLogo, WebhooksLogo, type Icon,
} from '@phosphor-icons/react';
import type { HostCardMark } from '../../shared/host-message-kind';

import { agentName } from '@elmo/orca-client/orca-tree';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import {
  agentMessageCanCopy,
  agentMessagePrimarySender,
  agentMessageSavedKind,
  agentMessageSenderDisplayName,
  agentMessageSendersShown,
  UNNAMED_SENDER_LABEL,
  type OrcaAgentMessage,
} from '../../shared/agent-message-presentation';

const plainBody = (text: string) => <div className="fm-agent-card-prose">{text}</div>;

/** The card itself, folded until pressed: a round mark, the quiet words, the words that count, a caret, and what is under
 *  them. A message between agents and a chat's task list (OrcaDockedTaskList.tsx) are both this card. */
export function AgentCard({ heading, label, avatar, words, wordsAttrs, names, defaultOpen = false, children }: {
  /** The card's kind, for its styles and tests. */
  heading: string;
  /** Set on the quiet words where a kind draws them its own way. */
  wordsAttrs?: Readonly<Record<`data-${string}`, string | undefined>>;
  avatar: ReactNode | ((open: boolean) => ReactNode);
  words: ReactNode | ((open: boolean) => ReactNode);
  names: ReactNode | ((open: boolean) => ReactNode);
  /** What the toggle is called; its quiet words by default. */
  label?: string;
  defaultOpen?: boolean;
  /** The body, drawn while open; without one the card does not open. */
  children: (() => ReactNode) | null;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const labelId = useId();
  const bodyId = useId();
  const isOpen = !!children && open;
  return (
    <TranscriptBox>
      <div className="fm-agent-card" data-state={isOpen ? 'open' : 'closed'} data-heading={heading}>
        <div className="fm-agent-card-head">
          {children ? (
            <button
              type="button"
              className="fm-agent-card-toggle"
              aria-label={label}
              aria-labelledby={label ? undefined : labelId}
              aria-controls={bodyId}
              aria-expanded={isOpen}
              onClick={() => setOpen((value) => !value)}
            />
          ) : null}
          {typeof avatar === 'function' ? avatar(isOpen) : avatar}
          <span id={labelId} className="fm-agent-card-heading" {...wordsAttrs}>{typeof words === 'function' ? words(isOpen) : words}</span>
          {typeof names === 'function' ? names(isOpen) : names}
          {children ? <CaretDown aria-hidden="true" className="fm-agent-card-caret" /> : null}
        </div>
        {children ? (
          <div id={bodyId} className="fm-agent-card-body" hidden={!isOpen}>{isOpen ? children() : null}</div>
        ) : null}
      </div>
    </TranscriptBox>
  );
}

export function OrcaAgentMessageCard({
  message,
  renderBody = plainBody,
  defaultOpen = false,
  media = null,
}: {
  message: OrcaAgentMessage;
  /** Draws the body text (Orca: markdown). Plain pre-wrap text by default. */
  renderBody?: (text: string) => ReactNode;
  defaultOpen?: boolean;
  /** The message's images (A3: Orca's strip), at the top of the body. */
  media?: ReactNode;
}) {
  const host = message.host;
  // Orca's item mail (sender orca:items): the to-do mark and "Item update", no sender to name.
  const itemMail = message.heading === 'item-update';
  return (
    <AgentCard
      heading={message.heading}
      defaultOpen={defaultOpen || !!host?.open}
      avatar={itemMail ? (
        <span className="fm-agent-card-avatar" data-item-mail="" aria-hidden="true"><ListChecks /></span>
      ) : host ? (
        <HostMarkAvatar mark={host.mark} />
      ) : (
        <AgentAvatar agent={agentMessageSavedKind(agentMessagePrimarySender(message.from))} />
      )}
      words={message.headingText}
      wordsAttrs={{ 'data-item-mail': itemMail ? '' : undefined }}
      names={itemMail ? null : host ? (
        host.sender ? <div className="fm-agent-card-senders"><span className="fm-agent-card-sender" title={host.sender}>{host.sender}</span></div> : null
      ) : <AgentMessageSenders message={message} />}
    >
      {agentMessageCanCopy(message.text) || message.hasImages ? () => <>{media}{renderBody(message.text)}</> : null}
    </AgentCard>
  );
}

/** A host card's mark (Orca's automation and connector marks, else Orca's own chat mark), where an agent's logo goes. */
const HOST_MARK_ICONS: Record<string, Icon> = {
  github: GithubLogo,
  slack: SlackLogo,
  discord: DiscordLogo,
  google: GoogleLogo,
  webhook: WebhooksLogo,
  schedule: Clock,
  deadline: Hourglass,
  manual: Play,
};

function HostMarkAvatar({ mark }: { mark: HostCardMark }) {
  const MarkIcon = HOST_MARK_ICONS[mark.icon] ?? (mark.kind === 'orca' ? ChatCircleDots : Lightning);
  return (
    <span className="fm-agent-card-avatar" data-host-mark={mark.kind} aria-hidden="true"><MarkIcon /></span>
  );
}

/** An agent's own logo in the card's circle; `working`: it breathes, as its logo does in its row and its tab. */
export function AgentAvatar({ agent, working = false }: { agent: string | null | undefined; working?: boolean }) {
  return (
    <span className="fm-agent-card-avatar" data-working={working ? '' : undefined} title={agent ? agentName(agent) : undefined} aria-hidden="true">
      <AgentIcon agent={agent ?? null} />
    </span>
  );
}

/** Up to three names, comma separated, then how many more. */
function AgentMessageSenders({ message }: { message: OrcaAgentMessage }) {
  const { shown, more } = agentMessageSendersShown(message.from);
  const openParty = useChatLifecycle()?.openCrewParty;
  return (
    <div className="fm-agent-card-senders">
      {shown.length === 0 ? <span className="fm-agent-card-sender">{UNNAMED_SENDER_LABEL}</span> : null}
      {shown.map((sender, index) => {
        const sourceLabel = agentMessageSenderDisplayName(sender);
        const label = openParty ? chatTitleText(sourceLabel) : sourceLabel;
        return (
          <Fragment key={`${sender.party.address}:${index}`}>
            {openParty && sender.party.orcaSessionId ? (
              <button type="button" className="fm-agent-card-sender fm-agent-card-jump"
                title={sender.liveStatus ? `${label} · ${sender.liveStatus}` : label}
                aria-label={`Open ${label}'s chat`}
                onClick={() => openParty(sender.party.address)}>{label}</button>
            ) : (
              <span className="fm-agent-card-sender" title={sender.liveStatus ? `${label} · ${sender.liveStatus}` : label}>
                {label}
              </span>
            )}
            {index < shown.length - 1 ? <span aria-hidden="true">,</span> : null}
          </Fragment>
        );
      })}
      {more > 0 ? <span className="fm-agent-card-more">+{more}</span> : null}
    </div>
  );
}
