// The parts Orca's card template draws on one workspace card (packages/orca-sidebar/src/card-facts.ts), drawn in Fire's
// look. Orca's template decides which parts a card has, in what order and on which line; this file only gives each part
// Fire's mark. Every part carries its name and line as data, which the parity check reads (tools/orca-parity).
import type { ReactNode } from 'react';
import { BellSlash, CaretDown, GitBranch, Link, Moon, Note, Robot, SquareSplitHorizontal, Star, Terminal, Warning, XCircle } from '@phosphor-icons/react';
import type { CardPart } from '@elmo/orca-sidebar/generated/organizer';

// Orca's labels for the marks (WorktreeCardMetaBadges.tsx, worktree-card-header-items.tsx), in its English.
const ITEM_LABEL: Record<string, string> = {
  ports: 'Ports', links: 'Linked reviews and tasks', comment: 'Workspace notes', automation: 'Created by automation',
  cli: 'Created from the CLI', issue: 'Linked issue', issues: 'Linked issues', jira: 'Linked Jira', linear: 'Linked Linear',
  reviews: 'Linked reviews',
};

function itemMark(item: string): ReactNode {
  const [kind, count] = item.split(':');
  const label = ITEM_LABEL[kind] ?? kind;
  const icon = kind === 'comment' ? <Note aria-hidden="true" /> : kind === 'automation' ? <Robot aria-hidden="true" />
    : kind === 'cli' ? <Terminal aria-hidden="true" /> : <Link aria-hidden="true" />;
  return <span key={item} className="fm-ws-icon" role="img" aria-label={count ? `${label} (${count})` : label} data-orca-item={item}>{icon}</span>;
}

/** One mark of the title-row slot (worktree-card-title-status-row.tsx, WorktreeCardSlot.tsx), in Orca's English. The
 *  unread and the time's tone are facts the slot carries as data; Fire's look draws no mark for them yet. */
function slotMark(item: string): ReactNode {
  const [kind, count] = item.split(':');
  if (kind === 'needs') {
    const n = Number(count);
    return <span key={item} className="fm-ws-status" data-orca-item={item}>{n > 1 ? `${n} need you` : 'Needs you'}</span>;
  }
  if (kind === 'failed') return <span key={item} className="fm-ws-status" data-orca-item={item}><XCircle className="fm-ws-icon" aria-hidden="true" />Failed</span>;
  if (kind === 'sleeping') return <span key={item} className="fm-ws-icon" role="img" aria-label="Sleeping" data-orca-item={item}><Moon aria-hidden="true" /></span>;
  if (kind === 'working' || kind === 'monitoring') {
    return <span key={item} className="fm-ws-status" data-orca-item={item}>{kind === 'working' ? 'Working' : 'Monitoring'}</span>;
  }
  return null;
}

const foldWords = (part: CardPart) => `${part.folded ? 'Show' : 'Hide'} ${part.count} child workspace${part.count === 1 ? '' : 's'}`;

/** The fold of a card's child workspaces for the keyboard and screen readers, beside the row's button; its focus shows on
 *  the drawn fold (shell.css .fm-ws-fold). */
export function FoldButton({ parts, onPress }: { parts: readonly CardPart[]; onPress: () => void }) {
  const part = parts.find((item) => item.part === 'ChildToggle');
  if (!part) return null;
  return <button type="button" className="fm-ws-fold" aria-expanded={!part.folded} aria-label={foldWords(part)} onClick={onPress} />;
}

/** One part, or nothing for the agents, which are the card's fold. The title is the row's label, in its place. */
/** What a card's own controls do, outside its title line: the lineage chip folds the child workspaces
 *  (WorktreeLineageToggle.tsx), the agent mark stack opens the compact agent list (WorktreeCardAgents.tsx:74-78). */
export type CardPress = Readonly<{ childToggle?: () => void; agentMarks?: () => void; agentsOpen?: boolean }>;

function partMark(part: CardPart, index: number, press?: CardPress): ReactNode {
  const data = { 'data-orca-part': part.part, 'data-orca-line': part.line, key: `${part.part}:${index}` };
  switch (part.part) {
    case 'Agents':
      return null;
    case 'Title':
      return <span {...data} className="fm-label" data-orca-text={part.text}>{part.text}</span>;
    case 'PrimaryBadge':
    case 'PrimaryStar':
      return <span {...data} className="fm-ws-icon" role="img" aria-label="Primary worktree"><Star aria-hidden="true" /></span>;
    case 'NotificationsMuted':
      return <span {...data} className="fm-ws-icon" role="img" aria-label="Notifications muted"><BellSlash aria-hidden="true" /></span>;
    case 'Branch':
    case 'IdentityLabel':
      return <span {...data} className="fm-ws-status" data-orca-text={part.text}><GitBranch className="fm-ws-icon" aria-hidden="true" />{part.text}</span>;
    case 'ChildToggle': {
      // Drawn inside the row's button, so the keyboard and screen readers get a button of its own (FoldButton).
      return <span {...data} className="fm-ws-children" aria-hidden="true" title={foldWords(part)} data-orca-count={part.count}
        data-orca-folded={part.folded ? '' : undefined}
        onClick={press?.childToggle ? (event) => { event.stopPropagation(); press.childToggle!(); } : undefined}>
        <CaretDown className="fm-caret" weight="bold" aria-hidden="true" />{part.count}</span>;
    }
    case 'AgentMarkStack':
      return press?.agentMarks && part.line !== 'title' && part.line !== 'lane'
        ? <button type="button" {...data} className="fm-ws-status" data-orca-count={part.count} aria-expanded={!!press.agentsOpen}
          aria-label={`${press.agentsOpen ? 'Hide' : 'Show'} ${part.count} agents`}
          onClick={(event) => { event.stopPropagation(); press.agentMarks!(); }}>{part.count}</button>
        : <span {...data} className="fm-ws-status" data-orca-count={part.count}>{part.count}</span>;
    case 'TitlePrSlot':
      return <span {...data} className="fm-ws-status" data-orca-count={part.count}>{part.count}</span>;
    case 'Indicators':
      return <span {...data} className="fm-ws-status" data-orca-items={(part.items ?? []).join(' ')}>{(part.items ?? []).map(itemMark)}</span>;
    case 'RenameError':
    case 'DeleteFailed':
    case 'ConflictBadge':
    case 'RemoteBranchConflict':
      return <span {...data} className="fm-ws-icon" role="img" aria-label={part.text ?? part.part} data-orca-text={part.text}><Warning aria-hidden="true" /></span>;
    case 'TitleStatus':
      return (
        <span {...data} className="fm-ws-status" data-orca-items={(part.items ?? []).join(' ')} data-orca-text={part.text}>
          {(part.items ?? []).map(slotMark)}{part.text ? <span className="fm-trail">{part.text}</span> : null}
        </span>
      );
    case 'StatusLane':
      // Named, its contents not drawn yet (card-facts.ts CARD_WINDOW_GAPS).
      return <span {...data} hidden />;
    default:
      return part.text !== undefined
        ? <span {...data} className="fm-ws-status" data-orca-text={part.text}>{part.text}</span>
        : <span {...data} className="fm-ws-status">{part.part}</span>;
  }
}

/** The parts on one line of the card, in Orca's order. The child toggle is not among them: it sits by the title
 *  (cardTitleLine), whichever line Orca's template gives it. */
export function cardPartsOn(parts: readonly CardPart[], lines: readonly CardPart['line'][], press?: CardPress): ReactNode[] {
  return parts.flatMap((part, index) => (lines.includes(part.line) && part.part !== 'ChildToggle' ? [partMark(part, index, press)] : [])).filter(Boolean);
}

/** A workspace another group shows (open-beside.tsx elsewhereWords). */
export function ElsewhereMark({ words }: { words: string }) {
  return <span className="fm-ws-icon" role="img" aria-label={words} title={words}><SquareSplitHorizontal aria-hidden="true" /></span>;
}

/** The card's title line, its parts in Orca's order. Drawn right after the title (shell.css .fm-ws-marks), clear of the
 *  row's hover actions: the fold of its child workspaces, and the mark of a workspace another group shows (`elsewhere`,
 *  its words). */
export function cardTitleLine(parts: readonly CardPart[], name: string, press: CardPress, elsewhere: string | null): ReactNode {
  const toggles = parts.flatMap((part, index) => (part.part === 'ChildToggle' ? [partMark(part, index, press)] : []));
  return <>
    {parts.some((part) => part.part === 'Title') ? null : <span className="fm-label">{name}</span>}
    {cardPartsOn(parts, ['lane', 'title'])}
    {toggles.length || elsewhere ? <span className="fm-ws-marks">
      {toggles}
      {elsewhere ? <ElsewhereMark words={elsewhere} /> : null}
    </span> : null}
  </>;
}
