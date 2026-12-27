// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/agent-session-continuation/AgentSessionContinuationDialog.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Fire's dialog and controls show Orca's source, agent, optional agent setup, context and destination.
//   2. The agents come from the server (GET /api/chats/{id}/handoff: Orca's chat-capable agents that
//      preflight.detectAgents finds installed for the checkout), the intersection Orca's
//      useAgentMenuObservation + agentsOfferedForLaunch compute in the renderer. Orca's AgentLaunchPicker
//      is limited to chat agents and their per-agent model and effort drafts.
//   3. Starting calls the host's onStart(agent, prompt, options) (Fire: POST /api/chats/{id}/handoff, then
//      agent.launch) instead of launchAgentSessionContinuation; i18n strings are English.
//   4. Fire's desktop window owns focus, Escape and layout. The touch dialog keeps backdrop dismissal.
//      Push-to-talk leaves Space alone while it is open. Icons are Phosphor (Chats for lucide MessageSquarePlus).
//   5. While no agent can take over, the dialog asks again which are installed (ask-again.ts).
'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '@elmo/ui/dismiss';
import { CloseButton } from '@elmo/ui/CloseButton';
import { desktopWindows, FloatingSurface, windowHome } from '@elmo/ui/FireWindow';
import './agent-session-continuation.css';
import { fetchHandoffModels, type HandoffModels, type HandoffOptions } from '@elmo/orca-client/handoff-api';
import { useAskAgain } from '@elmo/orca-client/ask-again';
import { workspaceAgentChoices } from '@elmo/orca-client/chat-lifecycle-api';
import { useOffers } from '@elmo/orca-client/offers';
import { EffortSegments, OptionSelect } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { NATIVE_CHAT_SESSION_OPTION_COPY as COPY, nativeChatLevelLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels';
import { Chats, CircleNotch, Folder, GitBranch } from '@phosphor-icons/react';
import {
  buildAgentSessionContinuationPrompt,
  hasFullAgentSessionContext,
  type AgentSessionContinuationContextMode,
  type AgentSessionContinuationRequest,
} from '../../lib/agent-session-continuation';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { chooseInitialContinuationAgent, continuationModelSelection, isContinuationAgentAllowed } from './agent-session-continuation-selection';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';

export function getAgentLabel(agent: string): string {
  return tuiAgentDisplayName(agent) ?? agent;
}

export type ContinuationDestination = { name: string; branch?: string | null };

const HANDOFF_LIMITS = { minWidth: 384, minHeight: 280 };
const HANDOFF_SIZE = { width: 480, height: HANDOFF_LIMITS.minHeight };

type AgentSessionContinuationDialogProps = {
  open: boolean;
  request: AgentSessionContinuationRequest | null;
  /** The agents that can take over, in Orca's order (server-filtered). */
  agents: readonly string[];
  defaultAgent?: string | null;
  destination?: ContinuationDestination;
  /** Why the context or the agents could not be read, shown where Orca shows detection failures. */
  problem?: string | null;
  onOpenChange: (open: boolean) => void;
  /** Launches the new chat; resolves true once it exists. */
  onStart: (agent: string, prompt: string, options: HandoffOptions) => Promise<boolean>;
};

export function AgentSessionContinuationDialog({
  open,
  request,
  agents: listed,
  defaultAgent: preferred,
  destination,
  problem,
  onOpenChange,
  onStart,
}: AgentSessionContinuationDialogProps): ReactNode {
  const titleId = useId();
  const [pick, setPick] = useState<{ request: AgentSessionContinuationRequest | null; agent: string } | null>(null);
  const [contextPick, setContextPick] = useState<{
    request: AgentSessionContinuationRequest | null;
    mode: AgentSessionContinuationContextMode;
  } | null>(null);
  // One start's own token: a closed or reopened dialog no longer waits on a start it left behind.
  const [startingFor, setStartingFor] = useState<{ request: AgentSessionContinuationRequest } | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  if (!open) {
    if (pick) setPick(null);
    if (contextPick) setContextPick(null);
    if (startingFor) setStartingFor(null);
  }
  const contextMode = contextPick?.request === request ? contextPick.mode : 'focused';
  const starting = open && startingFor?.request === request;
  const [showStarting, setShowStarting] = useState(false);

  // What was installed since the dialog opened, when nothing could take over then.
  const [since, setSince] = useState<{ request: AgentSessionContinuationRequest; agents: readonly string[]; defaultAgent: string | null } | null>(null);
  const found = since && since.request === request ? since : null;
  const offered = found?.agents ?? listed;
  const defaultAgent = found?.defaultAgent ?? preferred;
  const agents = offered.filter((agent) =>
    isContinuationAgentAllowed(agent, request?.source.sourceAgent, request?.avoidSourceAgent),
  );
  const pickable = agents;
  useAskAgain(open && request && !agents.length ? request.worktreeId : null, workspaceAgentChoices,
    (answer) => { if (request) setSince({ request, agents: answer.agents, defaultAgent: answer.defaultAgent }); });
  const preparing = request === null && !problem;
  const controlsDisabled = request === null || starting;
  const hasFullContext = request ? hasFullAgentSessionContext(request.source) : false;

  const currentPick = pick?.request === request && pick && pickable.includes(pick.agent) ? pick : null;
  const selectedAgent =
    currentPick?.agent ??
    chooseInitialContinuationAgent({
      availableAgents: pickable,
      automaticAgents: pickable,
      sourceAgent: request?.avoidSourceAgent ? null : (request?.source.sourceAgent ?? null),
      defaultAgent,
    });

  const offersModels = useOffers(request?.worktreeId, 'models');
  const loadModels = Boolean(open && request && selectedAgent && offersModels);
  const [listing, setListing] = useState<{
    request: AgentSessionContinuationRequest; agent: string; catalog?: HandoffModels; error?: string;
  } | null>(null);
  const [drafts, setDrafts] = useState<{
    request: AgentSessionContinuationRequest; byAgent: Record<string, HandoffOptions>;
  } | null>(null);
  useEffect(() => {
    if (!loadModels || !request || !selectedAgent) return;
    const controller = new AbortController();
    fetchHandoffModels(request.worktreeId, selectedAgent, controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) setListing({ request, agent: selectedAgent, catalog });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setListing({ request, agent: selectedAgent, error: String(error) });
      },
    );
    return () => controller.abort();
  }, [request, selectedAgent, loadModels]);
  const current = loadModels && listing && listing.request === request && listing.agent === selectedAgent ? listing : null;
  const draft = request && selectedAgent && drafts?.request === request ? drafts.byAgent[selectedAgent] ?? {} : {};
  const selection = continuationModelSelection(current?.catalog ?? { models: [] }, draft);
  // A draft must never launch with empty options while its agent's catalog is reloading.
  const draftUnavailable = Boolean(draft.model || draft.effort) && loadModels && !current?.catalog;
  const choose = (next: HandoffOptions) => {
    if (!request || !selectedAgent) return;
    setDrafts((previous) => ({
      request,
      byAgent: { ...(previous?.request === request ? previous.byAgent : {}), [selectedAgent]: next },
    }));
  };

  useEffect(() => {
    if (!starting) {
      setShowStarting(false);
      return;
    }
    // Why: local launches are often instant; defer the spinner so fast paths do not flicker.
    const timer = window.setTimeout(() => setShowStarting(true), 200);
    return () => window.clearTimeout(timer);
  }, [starting]);

  const startButton = useRef<HTMLButtonElement>(null);
  // Measure the opening form when the agents arrive. Later choices
  // scroll inside that rectangle. FloatingSurface gives a saved size precedence over it.
  const [homeHeight, setHomeHeight] = useState(HANDOFF_SIZE.height);
  const opening = !preparing && !pick && !contextPick;
  const measure = useCallback((fields: HTMLDivElement | null) => {
    const panel = fields?.closest<HTMLElement>('.fm-desktop-window');
    if (!panel) return;
    // Measure before paint at the home width, even on a reopen where the saved width wraps more lines.
    const bounds = { width: window.innerWidth, height: window.innerHeight };
    const { width } = windowHome(HANDOFF_SIZE, bounds, HANDOFF_LIMITS);
    panel.style.width = `${width}px`;
    panel.style.height = 'auto';
    const height = panel.getBoundingClientRect().height;
    panel.style.width = '';
    panel.style.height = '';
    setHomeHeight(Math.ceil(height));
  }, []);
  useEffect(() => {
    if (open && request) startButton.current?.focus({ focusVisible: false } as FocusOptions);
  }, [open, request]);

  const handleStart = async (): Promise<void> => {
    if (!request || !selectedAgent || starting || draftUnavailable) return;
    const prompt = buildAgentSessionContinuationPrompt(request.source, contextMode);
    if (!prompt) return;
    const start = { request };
    setStartError(null);
    setStartingFor(start);
    let launched = false;
    try {
      launched = await onStart(selectedAgent, prompt, selection.options);
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    }
    setStartingFor((current) => (current === start ? null : current));
    if (launched) onOpenChange(false);
  };

  if (!open) return null;

  const sourceName = request?.source.sourceTitle?.trim();
  const sourceAgentLabel = request?.source.sourceAgent ? getAgentLabel(request.source.sourceAgent) : null;
  const startDisabled = controlsDisabled || agents.length === 0 || !selectedAgent || draftUnavailable;
  const contextHelp = !hasFullContext
    ? request?.source.sourceKind === 'chat'
      ? 'Uses recent messages currently loaded in this chat and the current workspace.'
      : 'Uses captured text and the current workspace.'
    : contextMode === 'focused'
      ? 'Uses the latest status and current workspace, reading older transcript details only when needed.'
      : 'Asks the new agent to read the complete saved session before continuing. This can take longer and use significant context, plan usage, or API credits.';

  return (
    <HandOffFrame titleId={titleId} startButton={startButton} homeHeight={homeHeight} close={() => onOpenChange(false)}>
      <div className="fm-handoff-body" ref={opening ? measure : undefined}>
        <p className="fm-handoff-description" id={`${titleId}-description`}>
          Start a fresh agent session from this stopping point. The original session stays unchanged.
        </p>
        <div className="fm-handoff-source">
          <div className="fm-handoff-source-name">{sourceName || 'Current session'}</div>
          {sourceAgentLabel && <div className="fm-handoff-source-agent">Original agent: {sourceAgentLabel}</div>}
        </div>

        <div className="fm-handoff-field">
          <span className="fm-handoff-label" id={`${titleId}-agent`}>Agent</span>
          <div className="fm-handoff-agents" role="radiogroup" aria-labelledby={`${titleId}-agent`}>
            {agents.map((agent) => (
              <div key={agent} className="fm-handoff-agent-row">
                <button
                  type="button"
                  role="radio"
                  className="fm-handoff-agent"
                  aria-checked={agent === selectedAgent}
                  disabled={controlsDisabled}
                  onClick={() => setPick({ request, agent })}
                >
                  <span className="fm-glyph" aria-hidden="true"><AgentIcon agent={agent} /></span>
                  <span className="fm-handoff-agent-name">{getAgentLabel(agent)}</span>
                </button>
                {agent === selectedAgent && current?.catalog?.models.length ? (
                  <span className="fm-model-controls">
                    <OptionSelect title={COPY.model} value={selection.model?.id ?? selection.unlisted}
                      choices={selection.rows.map(({ id, label }) => ({ value: id, label: label || id }))}
                      disabled={controlsDisabled} onChoose={(model) => {
                        if (model !== selection.unlisted) choose({ model, effort: draft.effort });
                      }} />
                    {selection.model?.efforts.length ? (
                      <OptionSelect title={COPY.effort} value={selection.effort}
                        choices={selection.model.efforts.map(({ value, label }) => ({ value, label: nativeChatLevelLabel(value, label) }))}
                        disabled={controlsDisabled} onChoose={(effort) => choose({ ...draft, effort })} />
                    ) : null}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
          {preparing && <p className="fm-handoff-note">Preparing saved chat context…</p>}
          {problem && <p className="fm-handoff-note fm-handoff-note--error">{problem}</p>}
          {request && agents.length === 0 && <p className="fm-handoff-note">No enabled agents were detected on this workspace host.</p>}
          {draftUnavailable && current?.error && <p className="fm-handoff-note fm-handoff-note--error" role="status">{current.error}</p>}
        </div>

        <div className="fm-handoff-field">
          <span className="fm-handoff-label" id={`${titleId}-context`}>Context</span>
          <EffortSegments
            efforts={[{ value: 'focused', label: 'Focused handoff (Recommended)' }, { value: 'full', label: 'Full session transcript' }]}
            unavailable={hasFullContext ? [] : ['full']}
            current={contextMode}
            labelledBy={`${titleId}-context`}
            disabled={controlsDisabled}
            onChoose={(value) => {
              if (value === 'focused' || value === 'full') setContextPick({ request, mode: value });
            }}
          />
          {request && <p className="fm-handoff-note">{contextHelp}</p>}
        </div>

        {destination && <div className="fm-handoff-field">
          <span className="fm-handoff-label">Starts in</span>
          <div className="fm-handoff-workspace">
            <span><Folder aria-hidden />{destination.name}</span>
            {destination.branch && <span><GitBranch aria-hidden />{destination.branch}</span>}
          </div>
        </div>}
        {startError ? <p className="fm-handoff-note fm-handoff-note--error" role="status">{startError}</p> : null}
      </div>

      <div className="fm-handoff-foot">
        <button type="button" className="fm-handoff-button" onClick={() => onOpenChange(false)}>
          Cancel
        </button>
        <button
          ref={startButton}
          type="button"
          className="fm-handoff-button fm-handoff-button--primary"
          data-surface-human-only=""
          disabled={startDisabled}
          onClick={() => void handleStart()}
        >
          {showStarting ? <CircleNotch className="fm-handoff-spin" aria-hidden="true" /> : null}
          {starting ? 'Starting…' : 'Start new session'}
        </button>
      </div>
    </HandOffFrame>
  );
}

function HandOffFrame({ titleId, startButton, homeHeight, close, children }: {
  titleId: string;
  startButton: RefObject<HTMLButtonElement>;
  homeHeight: number;
  close: () => void;
  children: ReactNode;
}) {
  const title = 'Hand Off to Another Agent';
  const frame = useRef<HTMLDivElement>(null);
  const desktop = desktopWindows();
  useDismiss(!desktop, close, [frame], { outside: false });
  // Portal events bubble through the pane that owns the dialog. Keep presses inside the window.
  if (desktop) return (
    <div className="fm-window-anchor" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
      <FloatingSurface surfaceId="handoff" title={title} icon={<Chats aria-hidden="true" />}
        initialSize={{ ...HANDOFF_SIZE, height: homeHeight }} constraints={HANDOFF_LIMITS}
        bodyClassName="fm-handoff" initialFocusRef={startButton} onDismiss={close}>
        {children}
      </FloatingSurface>
    </div>
  );

  return createPortal(
    <div
      className="fm-backdrop"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={frame}
        className="fm-window fm-handoff"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={`${titleId}-description`}
      >
        <div className="fm-window-head">
          <h2 id={titleId} className="fm-window-title fm-handoff-title">
            <Chats aria-hidden="true" />
            {title}
          </h2>
          <CloseButton onClose={close} />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
