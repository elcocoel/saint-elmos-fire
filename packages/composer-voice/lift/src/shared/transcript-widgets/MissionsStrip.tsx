/**
 * Live durable missions for the selected agent — the active `mission-*` cron
 * jobs that run in the Hermes gateway independent of this UI. A pure projection
 * of Babel's `GET /agents/{instance}/missions`; this surface only displays them
 * (missions are created by agents via the MCP tool, never here).
 *
 * Mirrors {@link ActivityStrip}'s entry visual: a status-colored mark + the
 * mission label, with the schedule/next-run as a subtle suffix. Renders nothing
 * when there are no missions — no empty strip, the calm floor stays calm.
 */

import { TactilePanel } from '../web-ui';

/** One durable mission as reported by Babel's missions endpoint. */
export type Mission = {
  name: string;
  schedule?: string | null;
  prompt_preview?: string | null;
  status?: string | null;
  next_run?: string | null;
};

const STATUS_MARK: Record<string, string> = {
  running: 'Active',
  scheduled: 'Scheduled',
  done: 'Done',
  completed: 'Done',
};

// Map a mission status onto the same three-tone styling ActivityStrip uses:
// done/completed -> success, running -> accent (live), else muted.
function statusClass(status: string | null | undefined): string {
  if (status === 'done' || status === 'completed') return 'text-[var(--status-success)]';
  if (status === 'running') return 'text-[var(--accent-muted)]';
  return 'text-[var(--text-tertiary)]';
}

function statusMark(status: string | null | undefined): string {
  return (status && STATUS_MARK[status]) || status || 'Scheduled';
}

// Prefer the human name; fall back to the prompt preview when the name is just
// the synthetic `mission-<id>` cron key (no information for the operator).
function missionLabel(m: Mission): string {
  const name = m.name?.trim();
  if (name && !/^mission-/i.test(name)) return name;
  const preview = m.prompt_preview?.trim();
  return preview || name || 'mission';
}

// A subtle trailing hint: prefer a concrete next-run, else the schedule, else a
// generic "scheduled". Rendered dimmer than the label, like the token line.
function missionSuffix(m: Mission): string | null {
  const nextRun = m.next_run?.trim();
  if (nextRun) return `runs ${nextRun}`;
  const schedule = m.schedule?.trim();
  if (schedule) return schedule;
  return 'scheduled';
}

export function MissionsStrip({ missions }: { missions: Mission[] }) {
  if (!missions || missions.length === 0) return null;

  return (
    <TactilePanel as="div" className="mb-6 rounded-sm border px-4 py-3">
      <div className="mb-2 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
        Missions
      </div>
      <ul className="space-y-1">
        {missions.map((m, i) => {
          const suffix = missionSuffix(m);
          return (
            <li key={i} className="flex gap-2 font-body text-body-sm leading-snug text-[var(--text-primary)]">
              <span className={statusClass(m.status)}>{statusMark(m.status)}</span>
              <span>
                {missionLabel(m)}
                {suffix && <span className="text-[var(--text-tertiary)]"> · {suffix}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </TactilePanel>
  );
}
