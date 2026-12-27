// Fire host file: start a chat in a workspace.
// The agents are Orca's chat agents installed for the workspace (GET /api/workspaces/agents), the models
// and efforts come from Orca's own catalog (agentSession.modelCatalog), and the chat is started with
// agent.launch (POST /api/workspaces/start), its first message optional. Drawn with the hand-off dialog's
// classes (one overlay language: the tokens worker's overlay set restyles both).
// A new chat in any folder: Orca's "Add project" beside the
// workspace opens Orca's "Add a project" step (AddProject.tsx); the folder chosen becomes the workspace the chat starts
// in (Orca adds it as a project, another app's chat starts there). Opened with no workspace (the panel head's "Add
// project"), the dialog starts on that step, for the app picked on the rail.
'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '@elmo/ui/dismiss';
import { CloseButton } from '@elmo/ui/CloseButton';
import './orca/components/agent-session-continuation/agent-session-continuation.css'; // the window's fields
import { ChatCircleText, CircleNotch, FolderSimplePlus } from '@phosphor-icons/react';
import { tuiAgentDisplayName } from '@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-display-names';
import { useAskAgain } from '@elmo/orca-client/ask-again';
import { pinDefault, startChat, workspaceAgents, workspaceModels, type AgentSurface, type ModelChoice } from '@elmo/orca-client/chat-lifecycle-api';
import { homeOfId, offers } from '@elmo/orca-client/offers';
import { ORCA_HOME, pickedHome } from '@elmo/orca-client/homes';
import { AddProject, ADD_PROJECT_TITLE } from './AddProject';
import { DefaultPin, EffortSegments, ModelChoiceList } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { OrcaLiveContext, useOrcaComposer } from '@elmo/orca-client/orca-live';
import { readComposerSettings, setComposerSetting, type ComposerSettings } from '@elmo/orca-client/orca-composer';
import { LaunchDefaults } from './LaunchDefaults';
import { AgentIcon, agentIconName } from '@elmo/ui/orca/components/agent/AgentIcon';

export type NewChatTarget = Readonly<{
  worktreeId: string;
  launchCommand?: { home: string; name: string };
  projectAction?: { label: string; onSelect: () => void };
  name: string;
  branch?: string | null;
  path?: string | null;
  /** The agent to offer first (e.g. that of the workspace's newest chat). */
  preferAgent?: string | null;
  showLaunchDefaults?: boolean;
  /** The pane the new chat opens in (a pane's "+"); without it, the focused pane. */
  groupId?: string | null;
  /** With no workspace yet (the panel head's "Add project"): the app the folder is for; else the rail's pick. */
  app?: string | null;
  /** Where each agent opens from the "+" that asked (Orca's "Open agents as"), when that pane offers terminals: the
   *  dialog then offers Orca's "Open in" (Chat, Terminal), starting at the agent's own. Without it, a chat. */
  surfaces?: Readonly<Record<string, AgentSurface>>;
  /** Opened from an app's own list of projects: a folder the app added closes the dialog, and this is called so the list
   *  shows it. An app that keeps no projects has nothing to list it in: the dialog goes on to the chat, as elsewhere. */
  onlyAdd?: () => void;
}>;

type Where = Readonly<{ worktreeId: string; name: string; path: string | null }>;

/** An agent of Orca's by Orca's name; an app's own by the app's. */
const label = (agent: string, workspace: string) => (homeOfId(workspace) ? null : tuiAgentDisplayName(agent)) ?? agentIconName(agent);
const OPEN_IN = [{ value: 'chat', label: 'Chat' }, { value: 'terminal', label: 'Terminal' }];

export function NewChatDialog({
  target,
  onClose,
  onStarted,
  onAdded,
  startRequest = (request) => startChat(request, fetch, request.worktree === target.worktreeId ? target.launchCommand : undefined),
  orderLabel,
}: {
  target: NewChatTarget;
  onClose: () => void;
  onStarted: (sessionId: string) => void | Promise<void>;
  /** A folder was added (Orca's new project): the panel reads the tree again. */
  onAdded?: () => void | Promise<void>;
  startRequest?: (request: Parameters<typeof startChat>[0]) => Promise<string>;
  orderLabel?: string;
}) {
  const titleId = useId();
  const frame = useRef<HTMLDivElement>(null);
  const [where, setWhere] = useState<Where>(() => ({ worktreeId: target.worktreeId, name: target.name, path: target.path ?? null }));
  const [adding, setAdding] = useState(() => !target.worktreeId);
  const [addTitle, setAddTitle] = useState(ADD_PROJECT_TITLE);
  // Whose folder: the workspace's app, else (no workspace yet) the one named or picked on the rail; null is Orca.
  const appOf = (worktreeId: string): string | null => {
    const app = homeOfId(worktreeId) ?? (worktreeId ? null : target.app ?? pickedHome());
    return app && app !== ORCA_HOME ? app : null;
  };
  const [agents, setAgents] = useState<string[] | null>(null);
  const [agent, setAgent] = useState<string | null>(null);
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  // Orca's "Open in" for this start: the agent's own place until the user picks the other (AgentLaunchOpenIn.tsx).
  const [openIn, setOpenIn] = useState<{ agent: string; surface: AgentSurface } | null>(null);
  const surface: AgentSurface = target.surfaces && agent
    ? (openIn?.agent === agent ? openIn.surface : target.surfaces[agent] ?? 'chat') : 'chat';
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const live = useOrcaComposer(where.worktreeId);
  const availability = useContext(OrcaLiveContext).availability;
  const [host, setHost] = useState<ComposerSettings | null>(null);
  const [explicit, setExplicit] = useState(false);
  const settingsScope = useRef({ worktree: where.worktreeId, agent });
  settingsScope.current = { worktree: where.worktreeId, agent };
  // The model choice is core with Talk: an app that offers none starts its new chat on its own default model.
  const pickModel = offers(where.worktreeId, 'models');

  useEffect(() => {
    if (!where.worktreeId) return;
    let liveRequest = true;
    setAgents(null);
    setAgent(null);
    setHost(null);
    const worktree = where.worktreeId;
    if (live) {
      readComposerSettings(worktree)
        .then((settings) => {
          if (!liveRequest) return;
          setHost(settings);
          const enabled = settings.agents.filter((entry) => entry.enabled).map((entry) => entry.id);
          setAgents(enabled);
          setAgent(enabled.includes(target.preferAgent ?? '') ? target.preferAgent! : settings.defaultAgent ?? enabled[0] ?? null);
        })
        .catch(() => liveRequest && setProblem('Orca’s launch settings are unavailable.'));
      return () => { liveRequest = false; };
    }
    workspaceAgents(worktree)
      .then((list) => {
        if (!liveRequest) return;
        setAgents(list);
        setAgent(list.includes(target.preferAgent ?? '') ? target.preferAgent! : list[0] ?? null);
      })
      .catch((error: unknown) => liveRequest && setProblem(error instanceof Error ? error.message : String(error)));
    return () => { liveRequest = false; };
  }, [where.worktreeId, target.preferAgent, live]);
  // No agent here when the dialog asked: the one installed since comes by itself, and is picked as on opening.
  useAskAgain(agents?.length === 0 && where.worktreeId ? where.worktreeId : null, async (worktree) => {
    if (!live) return { settings: null, list: await workspaceAgents(worktree) };
    const settings = await readComposerSettings(worktree);
    return { settings, list: settings.agents.filter((entry) => entry.enabled).map((entry) => entry.id) };
  }, ({ settings, list }) => {
    if (!list.length) return;
    if (settings) setHost(settings);
    setAgents(list);
    setAgent(list.includes(target.preferAgent ?? '') ? target.preferAgent! : settings?.defaultAgent ?? list[0]!);
  });

  useEffect(() => {
    if (!live || !where.worktreeId || availability === undefined) return;
    let active = true;
    void readComposerSettings(where.worktreeId).then((settings) => {
      if (!active) return;
      const enabled = settings.agents.filter((entry) => entry.enabled).map((entry) => entry.id);
      setAgents((previous) => previous && enabled.join() === previous.join() ? previous : enabled);
      setAgent((previous) => previous && !enabled.includes(previous) ? settings.defaultAgent ?? enabled[0] ?? null : previous);
      setHost((previous) => previous ? { ...previous, agents: settings.agents, defaultAgent: settings.defaultAgent } : settings);
    }).catch(() => {});
    return () => { active = false; };
  }, [availability, live, where.worktreeId]);

  useEffect(() => {
    if (!agent) {
      if (live) {
        setModels([]);
        setModel(null);
        setEffort(null);
      }
      return;
    }
    setExplicit(false);
    if (!pickModel) {
      setModels([]);
      setModel(null);
      setEffort(null);
      return;
    }
    let current = true;
    const hostLive = live;
    setModels(null);
    Promise.all([
      workspaceModels(where.worktreeId, agent),
      hostLive ? readComposerSettings(where.worktreeId, agent) : Promise.resolve(null),
    ]).then(([list, settings]) => {
        if (!current) return;
        if (settings) setHost(settings);
        setModels(list);
        const chosen = list.find((m) => m.id === settings?.model) ?? list.find((m) => m.isDefault) ?? list[0] ?? null;
        setModel(chosen?.id ?? null);
        const savedEffort = chosen?.id === settings?.model ? settings?.effort : null;
        setEffort(chosen?.efforts.find((item) => item.value === savedEffort)?.value ?? chosen?.defaultEffort ?? chosen?.efforts[0]?.value ?? null);
      })
      .catch((error: unknown) => current && setProblem(error instanceof Error ? error.message : String(error)));
    return () => { current = false; };
  }, [agent, where.worktreeId, pickModel, live]);

  useDismiss(true, () => { if (!starting) onClose(); }, [frame], { outside: false }); // the backdrop's press is below

  const chosen = models?.find((m) => m.id === model) ?? null;
  // Another app's workspace: Fire holds that app's default for new chats, so each model
  // and the effort get a "make default" pin. Orca's own workspaces keep Orca's default (its settings).
  const pins = pickModel && (live || appOf(where.worktreeId) !== null) && Boolean(agent);
  const defaultModel = models?.find((m) => m.isDefault) ?? null;
  const [pinning, setPinning] = useState(false);
  const change = async (choice: Parameters<typeof setComposerSetting>[1]) => {
    if (pinning || starting) return;
    const scope = settingsScope.current;
    setPinning(true);
    setProblem(null);
    try {
      const next = await setComposerSetting(scope.worktree, choice);
      if (settingsScope.current.worktree !== scope.worktree || settingsScope.current.agent !== scope.agent) return;
      setHost((choice.key === 'enabled' || choice.key === 'defaultAgent') && choice.agent !== scope.agent
        ? (previous) => previous ? { ...previous, agents: next.agents, defaultAgent: next.defaultAgent } : next
        : choice.key === 'queueFollowUps'
          ? (previous) => previous ? { ...previous, queueFollowUps: next.queueFollowUps } : next
          : next);
      const enabled = next.agents.filter((entry) => entry.enabled).map((entry) => entry.id);
      setAgents(enabled);
      if (!enabled.includes(scope.agent ?? '')) setAgent(next.defaultAgent ?? enabled[0] ?? null);
      if (choice.key === 'model' || choice.key === 'effort') {
        const nextModel = models?.find((entry) => entry.id === next.model);
        setModel(nextModel?.id ?? model);
        setEffort(next.effort ?? nextModel?.defaultEffort ?? nextModel?.efforts[0]?.value ?? null);
        setExplicit(false);
      }
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPinning(false);
    }
  };
  const pin = async (key: 'model' | 'effort', value: string) => {
    if (!agent || pinning) return;
    if (live) {
      const modelId = key === 'model' ? value : model;
      if (modelId) await change({ key, agent, model: modelId, value });
      return;
    }
    setPinning(true);
    setProblem(null);
    try {
      setModels(await pinDefault({ worktree: where.worktreeId, agent, key, value }));
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPinning(false);
    }
  };
  const start = async () => {
    if (!agent || starting) return;
    setStarting(true);
    setProblem(null);
    try {
      const sessionId = await startRequest({
        worktree: where.worktreeId,
        agent,
        model: !live || explicit ? model : null,
        effort: (!live || explicit) && chosen?.efforts.length ? effort : null,
        prompt: prompt.trim() ? prompt : null,
        ...(surface === 'terminal' ? { terminal: true } : {}),
      });
      await onStarted(sessionId);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setStarting(false);
    }
  };
  const startButton = useRef<HTMLButtonElement>(null);

  return createPortal(
    <div
      className="fm-backdrop"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (!starting && event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={frame} className="fm-window fm-handoff fm-newchat" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="fm-window-head">
          <h2 id={titleId} className="fm-window-title fm-handoff-title">
            {adding ? <FolderSimplePlus aria-hidden="true" /> : <ChatCircleText aria-hidden="true" />}
            {adding ? addTitle : orderLabel ? `New chat · ${orderLabel}` : 'New chat'}
          </h2>
          <CloseButton onClose={() => { if (!starting) onClose(); }} />
        </div>
          {adding ? null : (
            <p className="fm-handoff-description fm-newchat-where">
              <span className="fm-newchat-where-text">
                In <strong>{where.name}</strong>{where.path ? <> · <span className="fm-handoff-path">{where.path}</span></> : null}
              </span>
              {/* Orca's "Add project" (its sidebar's folder-plus): another folder for this chat. */}
              {!orderLabel && <button type="button" className="fm-newchat-add" data-add-project="" disabled={starting || pinning}
                onClick={() => { setProblem(null); setAdding(true); }}>
                <FolderSimplePlus aria-hidden="true" />Add project
              </button>}
            </p>
          )}
        {adding ? (
          <AddProject
            app={appOf(where.worktreeId)}
            start={where.path}
            canGoBack={!!where.worktreeId}
            onTitle={setAddTitle}
            alternative={target.projectAction && { label: target.projectAction.label, onSelect: () => {
              onClose();
              target.projectAction?.onSelect();
            } }}
            onBack={() => (where.worktreeId ? setAdding(false) : onClose())}
            onAdded={(added) => {
              if (target.onlyAdd && added.added !== 'folder') {
                onClose();
                target.onlyAdd();
                void onAdded?.();
                return;
              }
              setWhere({ worktreeId: added.worktreeId, name: added.name, path: added.path });
              setProblem(null);
              setAdding(false);
              void onAdded?.();
            }}
          />
        ) : <>

        <div className="fm-handoff-body">
          <div className="fm-handoff-field">
            <span className="fm-handoff-label" id={`${titleId}-agent`}>Agent</span>
            <div className="fm-handoff-agents" role="radiogroup" aria-labelledby={`${titleId}-agent`}>
              {(agents ?? []).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  className="fm-handoff-agent"
                  aria-checked={id === agent}
                  disabled={starting || pinning}
                  onClick={() => setAgent(id)}
                >
                  <span className="fm-glyph" aria-hidden="true"><AgentIcon agent={id} /></span>
                  <span className="fm-handoff-agent-name">{label(id, where.worktreeId)}</span>
                </button>
              ))}
            </div>
            <div className="fm-handoff-note">
              {agents === null && !problem ? <p>Finding the agents installed here…</p> : null}
              {agents?.length === 0 ? <p>No chat agents are installed for this workspace.</p> : null}
            </div>
          </div>

          {/* The overlay's model list and effort segments, as the composer's model popover draws them. An app that has named
              no model yet (some do in their first chat) has nothing to choose from: it starts on its own default. */}
          {pickModel && models?.length !== 0 ? <div className="fm-handoff-field">
            <span className="fm-handoff-label" id={`${titleId}-model`}>Model</span>
            {models === null ? (
              <p className="fm-handoff-note">Loading models…</p>
            ) : (
              <div className="fm-newchat-models">
                <ModelChoiceList
                  models={pins ? models : models.map((m) => ({ ...m, label: m.isDefault ? `${m.label} (default)` : m.label }))}
                  current={model}
                  disabled={starting}
                  busy={pinning}
                  label="Model"
                  onChoose={(id) => {
                    if (id === model) return;
                    const next = models.find((m) => m.id === id) ?? null;
                    setExplicit(true);
                    setModel(next?.id ?? null);
                    setEffort(next?.defaultEffort ?? next?.efforts[0]?.value ?? null);
                  }}
                  {...(pins ? { defaultId: live ? host?.model ?? null : defaultModel?.id ?? null, onPin: (id: string) => void pin('model', id) } : {})}
                />
              </div>
            )}
          </div> : null}

          {chosen?.efforts.length ? (
            <div className="fm-handoff-field fm-newchat-effort">
              <span className="fm-handoff-label" id={`${titleId}-effort`}>Effort</span>
              {(() => {
                const segments = (
                  <EffortSegments
                    efforts={chosen.efforts}
                    current={effort}
                    labelledBy={`${titleId}-effort`}
                    disabled={starting}
                    onChoose={(value) => { setExplicit(true); setEffort(value); }}
                  />
                );
                return pins && effort ? (
                  <span className="fm-option-pinned">
                    {segments}
                    <DefaultPin
                      pinned={live ? host?.model === model && host?.effort === effort : effort === chosen.defaultEffort}
                      what={`${chosen.efforts.find((e) => e.value === effort)?.label ?? effort} effort`}
                      disabled={starting || pinning}
                      onPin={() => void pin('effort', effort)}
                    />
                  </span>
                ) : segments;
              })()}
            </div>
          ) : null}

          {/* Orca 1.4.309's "Open in" (AgentLaunchOpenIn.tsx): Chat or Terminal, the agent's own place first chosen. */}
          {target.surfaces && agent ? (
            <div className="fm-handoff-field fm-newchat-open-in">
              <span className="fm-handoff-label" id={`${titleId}-open-in`}>Open in</span>
              <EffortSegments
                efforts={OPEN_IN}
                current={surface}
                labelledBy={`${titleId}-open-in`}
                disabled={starting}
                onChoose={(value) => setOpenIn({ agent, surface: value === 'terminal' ? 'terminal' : 'chat' })}
              />
            </div>
          ) : null}

          {live && host ? (
            <LaunchDefaults initiallyOpen={target.showLaunchDefaults} settings={host} agent={agent} disabled={starting || pinning || models === null} onChange={(choice) => void change(choice)} />
          ) : null}

          <div className="fm-handoff-field">
            <label className="fm-handoff-label" htmlFor={`${titleId}-prompt`}>{orderLabel ? "What should this chat work on?" : "First message"} <span className="fm-newchat-optional">optional</span></label>
            <textarea
              id={`${titleId}-prompt`}
              className="fm-newchat-prompt"
              data-surface-human-only=""
              rows={3}
              value={prompt}
              disabled={starting}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          {problem ? <p className="fm-handoff-note fm-handoff-note--error" role="status">{problem}</p> : null}
        </div>

        <div className="fm-handoff-foot">
          <button type="button" className="fm-handoff-button" disabled={starting} onClick={onClose}>Cancel</button>
          <button
            ref={startButton}
            type="button"
            className="fm-handoff-button fm-handoff-button--primary"
            disabled={!agent || !models || starting || pinning}
            onClick={() => void start()}
          >
            {starting ? <CircleNotch className="fm-handoff-spin" aria-hidden="true" /> : null}
            {starting ? 'Starting…' : surface === 'terminal' ? 'Start in terminal' : 'Start chat'}
          </button>
        </div>
        </>}
      </div>
    </div>,
    document.body,
  );
}
