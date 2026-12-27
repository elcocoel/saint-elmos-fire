// Tab rows as Fire draws them (TabGroupPanel with Fire's CSS), mounted one per row at the width and tab count the driver
// asks for (tab-row-fit.test.mts): a bot's group (its pinned Home, the + and the page button at the row's end) and an
// ordinary chat group (the + only). window.mountRows(rows) draws them; each row is a pane of that width.
import '@elmo/composer-voice/fire-window';
import '@elmo/transcript/orca/orca-theme.css';
import '@elmo/chat-lifecycle/orca/components/tab-bar/tab-bar-new-chat.css';
import '@elmo/side-pane/bot-page/bot-page.css';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { DndContext } from '@dnd-kit/core';
import { Plus } from '@phosphor-icons/react';
import TabGroupPanel, { RowEndContext } from '@elmo/transcript/orca/components/tab-group/TabGroupPanel';
import { BotPageButton } from '@elmo/side-pane/bot-page/BotPageButton';
import { SpeakerTurn } from '@/shared/transcript-widgets';

export type Row = { id: string; width: number; bot: boolean; titles: string[]; active: number };

const EDGES = { touchesLeftEdge: true, touchesRightEdge: true, touchesTopEdge: true, touchesBottomEdge: true,
  suppressLeftBorder: false, suppressRightBorder: false, suppressBottomBorder: false };
const glyph = <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" /></svg>;
const bot = { id: 'b1', name: 'Techno Market' } as never;

function Pane({ row }: { row: Row }) {
  const tabs = row.titles.map((title, i) => ({
  id: `${row.id}-t${i}`, title, agent: 'claude', glyph,
  hostTab: row.bot && i === 0 ? { pinned: true } as never : undefined,
  }));
  const panel = (
  <TabGroupPanel groupId={row.id} tabs={tabs} activeTabId={tabs[row.active]?.id ?? null} isFocused hasSplitGroups={false}
    edges={EDGES} onActivateTab={() => {}} onCloseTab={() => {}}
    newTab={<button type="button" className="fm-tab-new" aria-label="New tab" data-tab-new-button=""><Plus aria-hidden="true" /></button>}>
    <div />
  </TabGroupPanel>
  );
  return (
  <div data-row={row.id} style={{ display: 'flex', width: row.width, height: 64 }}>
    {row.bot ? <RowEndContext.Provider value={<BotPageButton bot={bot} open={false} onPress={() => {}} />}>{panel}</RowEndContext.Provider> : panel}
  </div>
  );
}

const root = createRoot(document.getElementById('root')!);
(window as unknown as { mountRows: (rows: Row[]) => void }).mountRows = (rows) => {
  flushSync(() => root.render(
  <div className="fm-shell"><div className="fm-main" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
    <DndContext>{rows.map((row) => <Pane key={row.id} row={row} />)}</DndContext>
    <div data-reply="" style={{ width: 400 }}>
      <SpeakerTurn turn={{ id: 'r1', speaker: { endpoint: 'claude' }, content: 'The pictures are parked.', createdAt: '' } as never}
        labelFor={() => 'Claude'} />
    </div>
  </div></div>,
  ));
};

// Each row's pane, strip, "+", page button and tabs, in the pane's own coordinates (tab-row-fit.test.mts judges them).
(window as unknown as { measureRows: (rows: Row[]) => unknown }).measureRows = (rows) => rows.map((row) => {
  const pane = document.querySelector(`[data-row="${row.id}"]`)!;
  const box = (e: Element | null) => (e ? e.getBoundingClientRect() : null);
  const p = box(pane)!;
  const strip = pane.querySelector('.terminal-tab-strip')!;
  const s = box(strip)!;
  const plus = box(pane.querySelector('[data-tab-new-button]'));
  const end = box(pane.querySelector('.fm-row-end [data-bot-page-toggle]'));
  const area = box(strip.closest('[role="tablist"]')!.parentElement)!;
  return {
    id: row.id, pane: p.right - p.left,
    strip: { left: s.left - p.left, right: s.right - p.left, scrolls: strip.scrollWidth > strip.clientWidth + 0.5 },
    plus: plus && { left: plus.left - p.left, right: plus.right - p.left },
    rowEnd: end && { left: end.left - p.left, right: end.right - p.left },
    // Room the tabs' part of the row has left after its "+".
    spare: area.right - (plus ?? s).right,
    // Room the row has for its tabs: the tabs' part less a row's square for its "+" and the strip's line (orca-theme.css
    // --fm-tab-room).
    room: box(pane.querySelector('.fm-tab-room'))!.width - parseFloat(getComputedStyle(document.documentElement).fontSize) * 2 - 1,
    tabs: [...pane.querySelectorAll('[data-testid="sortable-tab"]')].map((tab) => {
      const t = tab.getBoundingClientRect();
      const label = tab.querySelector('.tab-label') as HTMLElement;
      const x = tab.querySelector('[data-tab-close-button]');
      const xb = box(x);
      let hit = false;
      if (xb && xb.width > 0) {
        const cx = (xb.left + xb.right) / 2, cy = (xb.top + xb.bottom) / 2;
        hit = cx >= s.left && cx <= s.right && !!document.elementFromPoint(cx, cy)?.closest('[data-tab-close-button]')?.isSameNode(x);
      }
      return {
        title: tab.getAttribute('data-tab-title') ?? '', active: tab.getAttribute('data-active') === 'true',
        left: t.left - p.left, right: t.right - p.left,
        whole: t.left >= s.left - 0.5 && t.right <= s.right + 0.5,
        named: label.scrollWidth <= label.clientWidth + 0.5,
        // How much of the name shows (its letters' box inside the tab).
        nameShown: Math.max(0, Math.min(label.getBoundingClientRect().right, t.right) - Math.max(label.getBoundingClientRect().left, t.left)),
        marked: (() => { const m = tab.querySelector('.fm-glyph')!.getBoundingClientRect(); return m.left >= t.left - 0.5 && m.right <= t.right + 0.5; })(),
        x: xb && { left: xb.left - p.left, right: xb.right - p.left, hit },
      };
    }),
  };
});

// The two lines that must be one thickness: the open tab's line, and the line beside an agent's reply (SpeakerTurn).
(window as unknown as { lineThickness: () => unknown }).lineThickness = () => {
  const reply = document.querySelector("[data-reply] [class*=\"border-l\"]");
  if (!reply) throw new Error("the reply has no line");
  const tabLine = document.querySelector('[data-testid="sortable-tab"][data-active="true"] > span[aria-hidden]');
  return { reply: parseFloat(getComputedStyle(reply).borderLeftWidth), tabLine: tabLine ? tabLine.getBoundingClientRect().height : null };
};

// Each scrolling strip sent part of the way (a share of how far it goes) and left to rest: where its start lands, against
// its tabs (tab-row-fit.test.mts: at rest no tab is cut at the strip's start). At rest: every strip stood still for a few
// frames. One that rests with a tab cut gets five seconds to move on, for a snap a busy computer is late with.
(window as unknown as { restRows: (rows: Row[], share: number) => Promise<unknown> }).restRows = async (rows, share) => {
  const strips = rows.map((row) => document.querySelector(`[data-row="${row.id}"] .terminal-tab-strip`) as HTMLElement);
  for (const strip of strips) strip.scrollLeft = share * (strip.scrollWidth - strip.clientWidth);
  const facts = () => rows.map((row, i) => {
    const strip = strips[i];
    if (strip.scrollWidth <= strip.clientWidth + 0.5) return null;
    const left = strip.getBoundingClientRect().left + strip.clientLeft;
    const cut = [...strip.children].map((tab) => tab.getBoundingClientRect())
      .find((box) => box.left < left - 1 && box.right > left + 1);
    return { id: row.id, scroll: strip.scrollLeft, furthest: strip.scrollWidth - strip.clientWidth,
      cut: cut ? { left: cut.left - left, right: cut.right - left } : null };
  }).filter((row) => row !== null);
  const began = performance.now();
  let still = 0, last = '';
  for (;;) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = strips.map((strip) => strip.scrollLeft).join();
    still = now === last ? still + 1 : 0;
    last = now;
    if (still < 5) continue;
    const found = facts();
    if (!found.some((row) => row.cut) || performance.now() - began > 5000) return found;
  }
};
