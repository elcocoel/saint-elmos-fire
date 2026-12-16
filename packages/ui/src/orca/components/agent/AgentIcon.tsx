// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/lib/agent-catalog.tsx (AgentIcon: which mark each agent gets, and the letter fallback)
//   src/renderer/src/components/status-bar/icons.tsx (ClaudeIcon, OpenAIIcon for Codex)
//   src/renderer/src/lib/agent-icon-glyphs.tsx (OpenCodeIcon, OmpIcon, AgentLetterIcon)
//   src/shared/agent-icons/*.png (the bundled favicons: Grok, Antigravity, Gemini, Hermes, Cursor, Kimi)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md). The marks themselves
// belong to their makers; Orca bundles them to name the agent, and so does this.
// Changes: only the agents Fire's chats run, with Orca's letter mark for any
// other; the favicons load through `new URL(…, import.meta.url)` (Vite bundles them, and node tests read the
// path); no Google favicon service (nothing leaves the machine); `cn` dropped.
import { useId } from 'react';

export type AgentIconProps = { agent: string | null | undefined; size?: number; className?: string };

function ClaudeIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path
        d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
        fill="#D97757"
        fillRule="nonzero"
      />
    </svg>
  );
}

function OpenAIIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg className={className} fill="currentColor" fillRule="evenodd" height={size} width={size} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.060c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.950-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.900c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
    </svg>
  );
}

function OpenCodeIcon({ size, className }: { size: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className={className}>
      <path d="M320 224V352H192V224H320Z" fill="currentColor" fillOpacity="0.28" />
      <path fillRule="evenodd" clipRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" fill="currentColor" />
    </svg>
  );
}

function OmpIcon({ size, className }: { size: number; className?: string }) {
  const gradientId = `${useId().replace(/:/g, '')}-omp-gradient`;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="oklch(0.7 0.24 340)" />
          <stop offset=".5" stopColor="oklch(0.62 0.21 295)" />
          <stop offset="1" stopColor="oklch(0.81 0.14 200)" />
        </linearGradient>
      </defs>
      <path fill={`url(#${gradientId})`} d="M10 14h44v9H43v33h-9V23h-9v22h-9V23H10z" />
    </svg>
  );
}

export function AgentLetterIcon({ letter, size = 14, className }: { letter: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" className={className}>
      <rect width="14" height="14" rx="3" fill="currentColor" fillOpacity="0.2" />
      <text x="7" y="10.5" textAnchor="middle" fontSize="8.5" fill="currentColor" fontWeight="700" fontFamily="system-ui, -apple-system, sans-serif">
        {letter}
      </text>
    </svg>
  );
}

// Connector ids and provider ids resolve through the same marks used by the composer.
const ALIASES: Readonly<Record<string, string>> = {
  'claude-code': 'claude', anthropic: 'claude', openai: 'codex',
  'github-copilot': 'copilot', 'copilot-cli': 'copilot', 'gemini-cli': 'gemini', 'opencode-go': 'opencode',
};
const canonical = (agent: string | null | undefined) => agent ? ALIASES[agent] ?? agent : agent;

const FAVICONS: Readonly<Record<string, string>> = {
  copilot: '/service-marks/github.svg',
  minimax: new URL('../../assets/agent-icons/minimax.svg', import.meta.url).href,
  grok: new URL('../../assets/agent-icons/grok.png', import.meta.url).href,
  antigravity: new URL('../../assets/agent-icons/antigravity.png', import.meta.url).href,
  gemini: new URL('../../assets/agent-icons/gemini.png', import.meta.url).href,
  hermes: new URL('../../assets/agent-icons/hermes.png', import.meta.url).href,
  cursor: new URL('../../assets/agent-icons/cursor.png', import.meta.url).href,
  kimi: new URL('../../assets/agent-icons/kimi.png', import.meta.url).href,
  // Fire: Orca as a home in the side panel's rail; its app icon (Orca 1.4.255's icon.icns, 64 px).
  orca: new URL('../../assets/agent-icons/orca.png', import.meta.url).href,
};

const NAMES: Readonly<Record<string, string>> = {
  copilot: 'GitHub Copilot', minimax: 'MiniMax',
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  omp: 'OMP',
  grok: 'Grok',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  hermes: 'Hermes',
  cursor: 'Cursor',
  kimi: 'Kimi',
  orca: 'Orca',
};

/** Which mark an agent gets (Orca's order): its own SVG, else its bundled favicon, else its letter. Exported for tests. */
export function agentIconKind(agent: string | null | undefined): 'claude' | 'openai' | 'opencode' | 'omp' | 'favicon' | 'letter' {
  agent = canonical(agent);
  if (agent === 'claude' || agent === 'claude-agent-teams') return 'claude';
  if (agent === 'codex') return 'openai';
  if (agent === 'opencode' || agent === 'opencode2') return 'opencode';
  if (agent === 'omp') return 'omp';
  if (agent && FAVICONS[agent]) return 'favicon';
  return 'letter';
}

export function agentIconName(agent: string | null | undefined): string {
  agent = canonical(agent);
  if (!agent) return 'Unknown agent';
  return NAMES[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1);
}

/** Orca's tiny provider mark for an agent (14px by default, Orca's size). */
export function AgentIcon({ agent, size = 14, className }: AgentIconProps) {
  agent = canonical(agent);
  switch (agentIconKind(agent)) {
    case 'claude':
      return <ClaudeIcon size={size} className={className} />;
    case 'openai':
      return <OpenAIIcon size={size} className={className} />;
    case 'opencode':
      return <OpenCodeIcon size={size} className={className} />;
    case 'omp':
      return <OmpIcon size={size} className={className} />;
    case 'favicon':
      return <img src={FAVICONS[agent!]} width={size} height={size} className={className} alt="" aria-hidden="true" style={{ borderRadius: 2 }} />;
    default:
      return <AgentLetterIcon letter={agent ? agentIconName(agent).charAt(0).toUpperCase() : '?'} size={size} className={className} />;
  }
}
