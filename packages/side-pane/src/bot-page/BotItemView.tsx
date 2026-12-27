// One of a bot's items in the bot's panel, as Orca 1.4.310 opens it from Home's list, in Fire's tokens.
// Ported from Orca 1.4.310 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/bots/items/BotItemPane.tsx (the back row, "← Home")
//   src/renderer/src/components/bots/items/BotItemView.tsx, BotItemHeader.tsx (the header: "#2 Title", the status menu,
//     "Item 2 · Home Chat · when"; a snoozed item's line; the description, the close note, Assignee, Chat and Done
//     means, then Activity, the comment box at the bottom)
//   src/renderer/src/components/bots/items/BotItemStatusNoteDialog.tsx (Waiting asks what it waits on),
//     BotItemSnooze.tsx (Snooze's presets, Unsnooze), BotItemCloseNote.tsx, BotItemAssigneeMenu.tsx (BotItemAssigneeRow),
//     BotItemChatLink.tsx
//   src/renderer/src/components/bots/items/BotItemActivityList.tsx, BotItemEventCard.tsx, BotItemCommentCard.tsx (each
//     event's line; a comment's words; the asking comment with its Needs you tag)
//   src/renderer/src/components/bots/items/BotItemQuickReplyRows.tsx (the open question's quick replies, the recommended
//     one first and marked Suggested, then Other…)
//   src/renderer/src/components/bots/items/BotItemCommentBox.tsx (Comment), BotItemReplyingTo.tsx ("Replying to:" the
//     line the box answers, × to hide it; the box's placeholder)
//   src/renderer/src/components/bots/items/BotItemQuestionStep.tsx, BotItemFoldedAnswer.tsx, use-bot-item-question-steps.ts
//     (a several-question ask as steps: folded lines with Change, Skip, "2 of 3 answered", Send), BotItemWaitCard.tsx
//   src/renderer/src/components/bots/items/BotItemLinkChips.tsx, BotItemChipButton.tsx, BotItemGitHubChip.tsx (the links as
//     chips under the header, "+N" for the rest), BotItemStepper.tsx and use-bot-item-walk.ts ("2 / 5", ↑ ↓)
//   src/renderer/src/components/bots/items/BotItemSnoozeDialog.tsx (Pick a time…), ItemAutomationChip.tsx (a wait's card),
//     bot-item-file-open.ts (a file link, in the bot's folder only), bot-item-held-answers.ts (picks kept across a reload),
//     bot-item-quick-reply-nav.ts and use-bot-item-chords.ts (the keys), BotItemCommentImages.tsx, BotItemCommentFiles.tsx
//     and use-bot-item-comment-attachments.ts (a comment's images and files, the box's attachments)
// Changes:
//   1. Read through the engine (GET /api/bots/{id}/items/{uid}: Orca's bots.items.show), again whenever the bot's page
//      is read again (Orca's botsChanged). An answer, a quick reply or a comment is Orca's bots.items.owner.comment,
//      sent by the engine as the person; a reply to the open question names it (questionId), as Orca's does.
//   2. The status menu, snooze and the Assignee menu are Orca's bots.items.owner.status, .snooze and .reassign, sent
//      the same way. Waiting's question shows under the header, not in a dialog; Snooze's presets sit in the status
//      menu, not a submenu, and Pick a time… opens Orca's month grid and quarter-hour time under the header straight
//      away (BotItemSnoozeDialog's custom time; the presets are already in the menu above it).
//   3. A worker's chip opens its chat in Fire (the engine reads it from Orca's orchestration store); a PR, issue or page
//      opens in the browser; a file's chip opens the file in a pane of the bot's group when it is inside the bot's folder
//      (bot-item-file-open.ts), else says it isn't; a wait's chip opens its card (ItemAutomationChip: what it waits for,
//      until when, Cancel while it waits), on a click, without the hover preview. The other chips carry tooltips, not
//      Orca's GitHub and worker cards, and "+N" lists every link as chips, not rows. The arrows' keys are Orca's
//      botItem.next and .previous (⌘⌥↓ ↑, Ctrl+Alt off Mac), Back's is botItem.back (⌘[, Alt+← off Mac), at their
//      default chords: Fire has no keybindings file to rebind them.
//   4. A several-question ask's picks are held on this device under the item and the ask, so a reload keeps them
//      (bot-item-held-answers.ts, in Fire's local storage rather than chat's draft store); a pick that fills the last
//      open line sends them all as one comment (botItemAnswersText), as Orca's does. Other… answers on the card; the box's
//      Enter answers the line "Replying to" names. Keys 1–n pick a reply, n+1 goes to Other…, ⌘↑ ↓ (Ctrl off Mac) step
//      through them (bot-item-quick-reply-nav.ts). A pick-several question (`--multi`) checks its rows until Send, or
//      Next on a step, sends the checked ones and Other's words as one answer (botItemPicksText).
//   5. Fire's icons (Phosphor) for Orca's lucide ones; the item's time in Orca's snooze-time words, a wait's deadline too.
//   6. A comment's images show as chat's image strip, read through the engine's chat image route; its files (`@path`s
//      of stored files) as chat's file cards, out of its words (BotItemCommentImages, BotItemCommentFiles). The box
//      attaches files through the engine's upload into Orca's store for the item's chat: images go as the comment's
//      images, other files as `@path` in its words (use-bot-item-comment-attachments.ts). No paste or drop into the box,
//      no skills.
'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, CaretDown, CaretUp, ChatCircle, Check, CheckCircle, Circle, FileText, GitMerge, GitPullRequest, Hourglass,
  House, LinkSimple, Minus, Paperclip, Star, UserCircle, X } from '@phosphor-icons/react';
import type { TreeBot } from '@elmo/orca-client/orca-tree';
import { useBotItem, type BotPageAutomation } from '@elmo/orca-client/bot-page';
import { writeBot, type BotSettingsWrite } from '@elmo/orca-client/bot-settings';
import { chatImageUrl } from '@elmo/orca-client/attachments-api';
import { uploadAgentSessionAttachment } from '@elmo/orca-client/orca/web-agent-session-attachment-upload';
import { appleKeyboard } from '@elmo/ui/client-platform';
import { useDismiss } from '@elmo/ui/dismiss';
import { NativeChatImageAttachments } from '@elmo/transcript/orca/components/native-chat/media/images/NativeChatImageAttachments';
import { NativeChatTextAttachments } from '@elmo/transcript/orca/components/native-chat/media/text/NativeChatTextAttachments';
import { ChatVisuals } from '@elmo/transcript/orca/components/native-chat/media/visuals/ChatVisuals';
import { withoutStoreAttachmentRefs } from '@elmo/transcript/orca/shared/native-chat-text-attachment-references';
import { answeredCount, askShape, assigneeName, closeNoteLead, commentPlaceholder, foldedLabel, heldAnswersText, itemActor, itemAskSteps,
  itemEventLine, itemReplyTarget, itemWaitEventId, itemIsOpen, itemNumber, itemSnoozed, itemStatusChoices,
  itemLinkChips, itemStatusName, itemWhere, label, moreLinksLabel, operationWrites, orderedReplies, picksText, quickReplyText,
  snoozeChoices, snoozedUntilLine, snoozePickAt, snoozePickRange, snoozeSlots, snoozeTime, splitPicks, waitDeadline, waitingAsk,
  type BotItemQuickReply, type BotRecord, type ItemAssignee, type ItemChip, type ItemEvent, type ItemAskSteps, type ItemLink,
  type ItemQuestion, type ItemRead } from '@elmo/orca-bots/generated/bot-settings';
import { MonthCalendar } from './MonthCalendar';
import { openBotFile, useBotFolder } from './bot-folder';

/** The item as the engine reads it, with the user's bots for the Assignee menu. */
type ShownItem = ItemRead & { bots?: { id: string; name: string; paused: boolean }[] };

const record = (bot: TreeBot) => ({ id: bot.id }) as BotRecord;

/** Mod as Orca's shortcuts read it (⌘ on a Mac keyboard, Ctrl elsewhere), alone with what else the chord names. */
function modDown(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  return appleKeyboard() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

const editable = (target: EventTarget | null): boolean => target instanceof HTMLElement
  && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable);

/** The open question's keys (useQuickReplyPaneKeys) while focus is in the item and not in a text field: 1–n press a
 *  reply row (a pick, or a check on a pick-several question), n+1 goes to Other…; ⌘↑ ↓ (Ctrl off Mac) step the focus
 *  through the rows and Other…, from Other… too. The rows are the ones `root` shows now. */
function useReplyKeys(root: React.RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const scope = root.current?.closest<HTMLElement>('[data-bot-item]') ?? root.current;
    if (!scope) return;
    const listener = (event: KeyboardEvent) => {
      const rows = root.current;
      if (!rows || event.defaultPrevented || event.isComposing) return;
      const nav = (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.altKey && !event.shiftKey && modDown(event);
      const digit = !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key);
      if (!nav && !digit) return;
      const buttons = [...rows.querySelectorAll<HTMLButtonElement>('[data-quick-reply]')];
      const other = rows.querySelector<HTMLInputElement>('[data-item-other]');
      if (nav) {
        if (editable(event.target) && event.target !== other) return;
        const stops: HTMLElement[] = other ? [...buttons, other] : buttons;
        if (!stops.length) return;
        event.preventDefault();
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = at === -1 ? (step > 0 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length;
        stops[next]!.focus({ preventScroll: true });
        stops[next]!.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (editable(event.target)) return;
      const index = Number(event.key) - 1;
      if (index < buttons.length) {
        event.preventDefault();
        buttons[index]!.click();
      } else if (index === buttons.length && other) {
        // Prevented, or the digit lands in the field it just focused.
        event.preventDefault();
        other.focus();
      }
    };
    scope.addEventListener('keydown', listener);
    return () => scope.removeEventListener('keydown', listener);
  }, [root]);
}

/** A row's key (BotItemQuickReplyRows' Key): the digit that presses it. */
const KeyMark = ({ n }: { n: number }) => <kbd className="fm-bot-item-key" data-key-hint="" aria-hidden="true">{n}</kbd>;

/** One quick reply row (BotItemQuickReplyRows): its key, its label and detail, Suggested on the recommended one; a held
 *  pick is pressed. On a pick-several question it carries a checkbox, checked while it is picked. */
function ReplyRow({ reply, n, picked, multi, onPick }: {
  reply: BotItemQuickReply; n: number; picked?: boolean; multi?: boolean; onPick: () => void;
}) {
  return (
    <button type="button" className="fm-bot-item-reply" data-quick-reply={reply.label} aria-pressed={multi ? !!picked : picked}
      onClick={onPick}>
      <KeyMark n={n} />
      {multi ? <span className="fm-bot-item-check" data-on={picked ? '' : undefined} aria-hidden="true">{picked ? <Check /> : null}</span> : null}
      <span className="fm-bot-item-reply-label">{reply.label}</span>
      {reply.detail ? <span className="fm-bot-item-reply-detail">{reply.detail}</span> : null}
      {reply.recommended ? (
        <span className="fm-bot-item-suggested"><Star aria-hidden="true" weight="fill" />{label('bots.items.ask.suggested')}</span>
      ) : null}
      {picked && !multi ? <Check aria-hidden="true" className="fm-bot-item-picked" /> : null}
    </button>
  );
}

/** Other…: the user's own words for a line (BotItemQuickReplyRows' Other row), with its key. */
function OtherAnswer({ n, onAnswer }: { n: number; onAnswer: (text: string) => void }) {
  const [other, setOther] = useState('');
  const sendOther = () => { if (other.trim()) { onAnswer(other.trim()); setOther(''); } };
  return (
    <form className="fm-bot-item-other" onSubmit={(event) => { event.preventDefault(); sendOther(); }}>
      <KeyMark n={n} />
      <input className="fm-bot-comment" value={other} placeholder={label('bots.items.ask.other')} aria-label={label('bots.items.ask.otherLabel')}
        data-item-other="" onChange={(event) => setOther(event.target.value)} />
      {/* Orca's ↵ key, once there are words: Enter sends them too. */}
      {other.trim() ? (
        <button type="submit" className="fm-bot-button fm-bot-button--ghost" aria-label={label('bots.items.ask.sendOther')}
          data-item-other-send="">↵</button>
      ) : null}
    </form>
  );
}

/** A pick-several question's rows (BotItemQuickReplyRows `multi`): each row checks or unchecks, Other… adds the user's
 *  words, and Send (Next on a step) sends the checked replies and the words as one answer. `initial`: the answer a
 *  reopened step held. */
function MultiRows({ replies, initial, action, onSubmit }: {
  replies: readonly BotItemQuickReply[]; initial?: string | null; action: 'send' | 'next'; onSubmit: (words: string) => void;
}) {
  const [start] = useState(() => (initial ? splitPicks(replies, initial) : { labels: [] as string[], other: '' }));
  const [checked, setChecked] = useState<string[]>(start.labels);
  const [other, setOther] = useState(start.other);
  const can = checked.length > 0 || other.trim().length > 0;
  const submit = () => { if (can) onSubmit(picksText(replies, checked, other)); };
  const flip = (name: string) => setChecked((was) => (was.includes(name) ? was.filter((at) => at !== name) : [...was, name]));
  return (
    <>
      {replies.map((reply, index) => (
        <ReplyRow key={reply.label} reply={reply} n={index + 1} multi picked={checked.includes(reply.label)} onPick={() => flip(reply.label)} />
      ))}
      <form className="fm-bot-item-other" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <KeyMark n={replies.length + 1} />
        <input className="fm-bot-comment" value={other} placeholder={label('bots.items.ask.other')} aria-label={label('bots.items.ask.otherLabel')}
          data-item-other="" onChange={(event) => setOther(event.target.value)} />
      </form>
      <div className="fm-bot-item-multi-foot">
        <button type="button" className={action === 'next' ? 'fm-bot-button fm-bot-button--ghost' : 'fm-bot-button'} data-item-multi-send=""
          disabled={!can} onClick={submit}>
          {action === 'next' ? label('components.native-chat.question.next') : label('bots.items.ask.send')}
        </button>
      </div>
    </>
  );
}

/** The open question's card: its words, then its question with its quick replies and Other… (BotItemCommentCard). Keys
 *  press the rows of a card with one question. */
export function QuestionCard({ question, onAnswer, chat = null }: { question: ItemQuestion; onAnswer: (text: string) => void; chat?: string | null }) {
  const card = useRef<HTMLDivElement>(null);
  useReplyKeys(card);
  const one = question.decisions.length <= 1;
  const replies = one ? orderedReplies(question.decisions[0]?.replies ?? []) : [];
  return (
    <div ref={card} className="fm-bot-item-question" data-surface-human-only="" data-item-question={question.eventId}>
      <span className="fm-bot-item-tag">{label('bots.items.status.needsYou')}</span>
      {question.gist ? <CommentWords chat={chat} text={question.gist} /> : null}
      {question.decisions.map((decision) => (
        <div key={decision.question} className="fm-bot-item-decision" role="group" aria-label={decision.question}>
          <p className="fm-bot-item-ask">{decision.question}</p>
          {decision.multi ? (
            <MultiRows replies={orderedReplies(decision.replies)} action="send" onSubmit={onAnswer} />
          ) : orderedReplies(decision.replies).map((reply, index) => (
            <ReplyRow key={reply.label} reply={reply} n={index + 1} onPick={() => onAnswer(quickReplyText(question, decision, reply))} />
          ))}
        </div>
      ))}
      {question.decisions.some((decision) => decision.multi) ? null : <OtherAnswer n={replies.length + 1} onAnswer={onAnswer} />}
    </div>
  );
}

/** The answers held for a several-question ask until they go as one comment (useBotItemQuestionSteps): a pick per
 *  line, the lines skipped, and the line Change reopened. Kept while the item is open. */
export type HeldAnswers = { askId: string; picks: (string | null)[]; skipped: number[]; reopened: number | null };

/** The line the card shows open (BotItemQuestionStep's `shown`): the one Change reopened, else the first still open. */
export function shownLine(steps: ItemAskSteps, held: HeldAnswers): number | undefined {
  if (held.reopened !== null) return held.reopened;
  const index = steps.lines.findIndex((line, at) => line.answered === null && !held.picks[at] && !held.skipped.includes(at));
  return index === -1 ? undefined : index;
}

/** A line folded to one row (BotItemFoldedLine): "✓ Question: answer", Change on a pick; a skipped line opens again. */
function FoldedLine({ line, answer, skipped, onOpen }: { line: string; answer?: string; skipped?: boolean; onOpen?: () => void }) {
  const words = skipped ? label('bots.items.ask.skipped') : answer ?? '';
  const short = foldedLabel(line);
  return (
    <div className="fm-bot-item-folded" data-item-folded={line} data-skipped={skipped ? '' : undefined}>
      {skipped ? <Minus aria-hidden="true" /> : <Check aria-hidden="true" className="fm-bot-item-picked" />}
      <span className="fm-bot-item-folded-words" title={`${line}: ${words}`}><span>{short}:</span> {words}</span>
      {onOpen ? (
        <button type="button" className="fm-bot-link" data-item-change={line}
          aria-label={skipped ? label('bots.items.ask.skipQuestion') : label('bots.items.ask.changeAnswer', { question: short, answer: words })}
          onClick={onOpen}>{skipped ? label('bots.items.ask.skip') : label('bots.items.ask.change')}</button>
      ) : null}
    </div>
  );
}

/** A several-question ask as steps (BotItemQuestionStep): each answered or picked line folds to one row, only the
 *  first open line shows with its replies and Skip; the pick that fills the last open line sends them all as one
 *  comment, and Send sends what is picked so far. */
function QuestionSteps({ question, chat, steps, held, onPick, onSkip, onChange, onSend }: {
  chat: string | null;
  question: ItemQuestion; steps: ItemAskSteps; held: HeldAnswers; onPick: (index: number, words: string, toggle?: boolean) => void;
  onSkip: (index: number, on: boolean) => void; onChange: (index: number) => void; onSend: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  useReplyKeys(card);
  const shown = shownLine(steps, held);
  const count = steps.lines.filter((line, index) => line.answered !== null || held.picks[index]).length;
  return (
    <div ref={card} className="fm-bot-item-question" data-surface-human-only="" data-item-question={question.eventId} data-item-steps="">
      <span className="fm-bot-item-tag">{label('bots.items.status.needsYou')}</span>
      {question.gist ? <CommentWords chat={chat} text={question.gist} /> : null}
      {steps.lines.map((line, index) => {
        if (index === shown) return null;
        if (line.answered !== null) return <FoldedLine key={line.question} line={line.line} answer={line.answered} />;
        if (held.skipped.includes(index)) return <FoldedLine key={line.question} line={line.line} skipped onOpen={() => onSkip(index, false)} />;
        const pick = held.picks[index];
        return pick ? <FoldedLine key={line.question} line={line.line} answer={pick} onOpen={() => onChange(index)} /> : null;
      })}
      {shown !== undefined ? (
        <div className="fm-bot-item-decision" role="group" aria-label={steps.lines[shown]!.question} data-item-step-line={shown}>
          <div className="fm-bot-item-step-head">
            <p className="fm-bot-item-ask">{steps.lines[shown]!.question}</p>
            <button type="button" className="fm-bot-link" data-item-skip="" aria-label={label('bots.items.ask.skipQuestion')}
              onClick={() => onSkip(shown, true)}>{label('bots.items.ask.skip')}</button>
          </div>
          {steps.lines[shown]!.multi ? (
            // A pick-several line: Next holds the checked replies as the line's answer (Change opens them again).
            <MultiRows key={shown} replies={steps.lines[shown]!.replies} initial={held.picks[shown]} action="next"
              onSubmit={(words) => onPick(shown, words, false)} />
          ) : (
            <>
              {steps.lines[shown]!.replies.map((reply, index) => (
                <ReplyRow key={reply.label} reply={reply} n={index + 1} picked={held.picks[shown] === reply.label}
                  onPick={() => onPick(shown, reply.label)} />
              ))}
              <OtherAnswer key={shown} n={steps.lines[shown]!.replies.length + 1} onAnswer={(words) => onPick(shown, words)} />
            </>
          )}
        </div>
      ) : null}
      <div className="fm-bot-item-steps-foot">
        <span>{answeredCount(count, steps.lines.length, held.skipped.length)}</span>
        <button type="button" className="fm-bot-button" data-item-steps-send="" disabled={!held.picks.some(Boolean)} onClick={onSend}>
          {label('bots.items.ask.send')}
        </button>
      </div>
    </div>
  );
}

const commentProse = (words: string) => <p className="fm-bot-item-words">{words}</p>;

function CommentWords({ chat, text }: { chat: string | null; text: string }) {
  return text.includes('::orca-') ? <ChatVisuals chat={chat} text={text} prose={commentProse} /> : commentProse(text);
}

/** A comment's words; an answered Needs you comment, its words and its questions (Orca folds it to them). Both without
 *  the `@path`s of stored files, whose cards stand for them. */
function AskedWords({ event, words, chat }: { event: ItemEvent; words: string; chat: string | null }) {
  const shape = askShape(event);
  if (!shape) return <CommentWords chat={chat} text={words} />;
  return (
    <>
      {shape.body && withoutStoreAttachmentRefs(shape.body) ? <CommentWords chat={chat} text={withoutStoreAttachmentRefs(shape.body)} /> : null}
      {shape.decisions.map((decision) => <p key={decision.question} className="fm-bot-item-words fm-bot-item-asked">{decision.question}</p>)}
    </>
  );
}

type Pick = { id: string; title: ReactNode; on?: boolean; disabled?: boolean; run: () => void } | 'separator';

/** A header menu (Orca's DropdownMenu), in Fire's menu. */
function HeaderMenu({ trigger, label: name, data, picks, disabled }: {
  trigger: ReactNode; label: string; data: string; picks: readonly Pick[]; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  return (
    <span className="fm-bot-item-menu" ref={root} data-open={open ? '' : undefined}>
      <button type="button" className="fm-bot-button fm-bot-button--ghost" aria-label={name} aria-haspopup="menu"
        aria-expanded={open} disabled={disabled} data-item-menu={data} onClick={() => setOpen(!open)}>
        {trigger}<CaretDown aria-hidden="true" />
      </button>
      {open ? (
        <span className="fm-ws-menu" role="menu">
          {picks.map((pick, index) => pick === 'separator' ? <span key={index} className="fm-popup-menu-separator" role="separator" /> : (
            <button key={pick.id} type="button" role="menuitem" className="fm-ws-menu-item" data-item-menu-pick={pick.id}
              disabled={pick.disabled} onClick={() => { setOpen(false); pick.run(); }}>
              <span className="fm-bot-item-pick">{pick.title}</span>
              {pick.on ? <Check aria-hidden="true" /> : null}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** A chip's icon (BotItemLinkChips' Chip, gitHubIcon): a worker's state as its row's dot, a PR or issue by its state, a
 *  web page, a file, a wait. */
function ChipIcon({ chip }: { chip: ItemChip }) {
  switch (chip.kind) {
    case 'worker': return <span className="fm-bot-dot" aria-hidden="true" />;
    case 'github':
      if (chip.type === 'issue') return chip.state === 'closed' ? <CheckCircle aria-hidden="true" /> : <Circle aria-hidden="true" />;
      return chip.state === 'merged' ? <GitMerge aria-hidden="true" /> : <GitPullRequest aria-hidden="true" />;
    case 'server-pr': return <GitPullRequest aria-hidden="true" />;
    case 'web': return <LinkSimple aria-hidden="true" />;
    case 'file': return <FileText aria-hidden="true" />;
    case 'automation': return <Hourglass aria-hidden="true" />;
  }
}

/** What the chips do: open a worker's chat, a file in the bot's folder, and a wait's card (the bot's waits, and its
 *  Cancel). */
type ChipActions = Readonly<{
  openChat: (sessionId: string) => void;
  openFile: ((path: string) => void) | null;
  waits: readonly BotPageAutomation[];
  cancelWait: (id: string) => void;
}>;

/** One link chip (BotItemChipButton): its icon and name, cut to fit, the whole name and what a row says on hover. A
 *  worker opens its chat, a PR, issue or page opens in the browser, a file opens in a pane, a wait opens its card. */
/** The wait chip whose card is open, and how to open or close it (LinkChips holds it: the card shows under the chips,
 *  out of the list that clips to two lines). */
type WaitOpen = { key: string | null; toggle: (key: string) => void };

function Chip({ chip, actions, wait }: { chip: ItemChip; actions: ChipActions; wait: WaitOpen }) {
  if (chip.kind === 'automation') {
    return (
      <button type="button" className="fm-bot-item-chip" data-item-chip="automation" aria-expanded={wait.key === chip.key}
        title={chip.label} onClick={() => wait.toggle(chip.key)}>
        <ChipIcon chip={chip} />
        <span className="fm-bot-item-chip-name">{chip.label}</span>
      </button>
    );
  }
  const open = chip.chat ? () => actions.openChat(chip.chat!) : chip.url ? () => openWeb(chip.url!)
    : chip.kind === 'file' && chip.ref && actions.openFile ? () => actions.openFile!(chip.ref!) : null;
  return (
    <button type="button" className="fm-bot-item-chip" data-item-chip={chip.kind} data-status={chip.state ?? undefined}
      title={chip.tip ? `${chip.label} · ${chip.tip}` : chip.label} disabled={!open} onClick={open ?? undefined}>
      <ChipIcon chip={chip} />
      <span className="fm-bot-item-chip-name">{chip.label}</span>
      {chip.suffix ? <span className="fm-bot-item-chip-suffix">{chip.suffix}</span> : null}
    </button>
  );
}

/** A wait linked to the item (ItemAutomationChip): its chip opens its card, which says what it waits for, until when,
 *  and cancels it while it still waits (the bot's waits list it; a wait that ended has no row there). */
function WaitCard({ chip, actions, root, onClose }: {
  chip: ItemChip; actions: ChipActions; root: React.RefObject<HTMLDivElement>; onClose: () => void;
}) {
  const wait = actions.waits.find((row) => row.kind === 'wait' && row.waitId === chip.ref) ?? null;
  return (
    <div ref={root} className="fm-bot-item-wait-card" role="dialog" aria-label={chip.label} data-item-wait-chip-card="">
      <span className="fm-bot-item-wait-card-name"><Hourglass aria-hidden="true" />{chip.label}</span>
      {wait ? <span className="fm-bot-item-wait-card-when">{waitDeadline(wait.until ?? null, Date.now())}</span> : null}
      {wait?.waitId ? (
        <button type="button" className="fm-bot-button fm-bot-button--ghost" data-item-wait-cancel=""
          aria-label={label('bots.waits.cancelNamed', { name: chip.label })}
          onClick={() => { onClose(); actions.cancelWait(wait.waitId!); }}>{label('bots.waits.cancel')}</button>
      ) : null}
    </div>
  );
}

/** A web link, in the browser, as the terminal's links open (http and https only). */
function openWeb(uri: string) {
  try {
    const url = new URL(uri);
    if (url.protocol === 'https:' || url.protocol === 'http:') window.open(url.href, '_blank', 'noopener,noreferrer');
  } catch { /* A malformed link stays inert. */ }
}

/** How many of the list's first chips show whole (useChipsThatFit): the list is two lines tall and clips the rest. An
 *  observer on the list tells which chips it clips; only a resize or a chip's own change tells it again. */
function useChipsThatFit(list: React.RefObject<HTMLUListElement | null>, count: number): number {
  const [shown, setShown] = useState(count);
  useEffect(() => {
    const box = list.current;
    setShown(count);
    if (!box || typeof IntersectionObserver === 'undefined') return;
    const clipped = new Set<number>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.chipIndex);
        if (entry.intersectionRatio > 0.99) clipped.delete(index); else clipped.add(index);
      }
      setShown(clipped.size ? Math.min(...clipped) : count);
    }, { root: box, threshold: [0, 1] });
    for (const chip of box.children) observer.observe(chip);
    return () => observer.disconnect();
  }, [list, count]);
  return shown;
}

/** The item's links as chips under the header (BotItemLinkChips): one or two lines, a finished worker last; the chips
 *  with no room go behind "+N", whose list shows every link. */
function LinkChips({ links, actions }: { links: readonly ItemLink[]; actions: ChipActions }) {
  const { chips, all } = useMemo(() => itemLinkChips(links), [links]);
  const list = useRef<HTMLUListElement>(null);
  const shown = useChipsThatFit(list, chips.length);
  const [more, setMore] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useDismiss(more, () => setMore(false), [root]);
  const [waitKey, setWaitKey] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useDismiss(waitKey !== null, () => setWaitKey(null), [card, list, root]);
  const wait: WaitOpen = { key: waitKey, toggle: (key) => { setMore(false); setWaitKey((was) => (was === key ? null : key)); } };
  const waitChip = waitKey ? all.find((chip) => chip.key === waitKey) ?? null : null;
  if (!chips.length) return null;
  const rest = all.length - shown;
  return (
    <>
      <div className="fm-bot-item-links">
        <ul ref={list} className="fm-bot-item-chips" aria-label={label('bots.items.view.links')}>
          {chips.map((chip, index) => (
            // React 18 has no inert prop: the attribute, as a string, keeps a clipped chip out of Tab.
            <li key={chip.key} data-chip-index={index} {...(index >= shown ? { inert: '' } as object : {})}
              aria-hidden={index >= shown || undefined}>
              <Chip chip={chip} actions={actions} wait={wait} />
            </li>
          ))}
        </ul>
        {rest > 0 ? (
          <span className="fm-bot-item-menu" ref={root}>
            <button type="button" className="fm-bot-item-chip" aria-label={moreLinksLabel(rest)} aria-expanded={more}
              data-item-more-links="" onClick={() => setMore(!more)}>+{rest}</button>
            {more ? (
              <span className="fm-ws-menu fm-bot-item-link-list" role="list" aria-label={label('bots.items.view.links')}>
                {all.map((chip) => <span key={chip.key} role="listitem"><Chip chip={chip} actions={actions} wait={wait} /></span>)}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {waitChip ? <WaitCard chip={waitChip} actions={actions} root={card} onClose={() => setWaitKey(null)} /> : null}
    </>
  );
}

/** The header (BotItemHeader): "#2 Title", the status menu with Snooze, "Item 2 · Home Chat · when", and a snoozed
 *  item's "Snoozed until …" with Unsnooze. Waiting asks what it waits on first (BotItemStatusNoteDialog). */
/** Pick a time… (BotItemSnoozeDialog's custom time): a day on the month grid, a quarter hour on it, and the wake time
 *  they make; a time already past on the chosen day rolls to the next open one. Starts on tomorrow at 9 AM. */
function SnoozePicker({ now, onSnooze, onClose }: { now: number; onSnooze: (until: number) => void; onClose: () => void }) {
  const [range] = useState(() => snoozePickRange(now));
  const [day, setDay] = useState(() => {
    const today = new Date(now);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  });
  const [minutes, setMinutes] = useState(range.minutes);
  const first = new Date(range.first);
  const last = new Date(range.last);
  const picked = day < first ? first : day > last ? last : day;
  const slots = snoozeSlots(picked.getTime(), now);
  const until = snoozePickAt(picked.getTime(), minutes, now);
  const time = slots.find((slot) => slot.at === until)?.name ?? '';
  const timePicks: Pick[] = slots.map((slot) => ({ id: `time-${slot.minutes}`, title: slot.name, on: slot.at === until,
    run: () => setMinutes(slot.minutes) }));
  return (
    <form className="fm-bot-item-wait fm-bot-item-snooze-pick" data-item-snooze-pick=""
      onSubmit={(event) => { event.preventDefault(); if (until !== null) onSnooze(until); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <p className="fm-bot-item-ask">{label('bots.items.snooze.pickTitle')}</p>
      <MonthCalendar autoFocus selected={picked} onSelect={setDay} today={new Date(now)} min={first} max={last} />
      <div className="fm-bot-item-snooze-time">
        <span>{label('bots.items.snooze.time')}</span>
        <HeaderMenu label={label('bots.items.snooze.time')} data="snooze-time" picks={timePicks} trigger={<span>{time}</span>} />
      </div>
      <span className="fm-bot-item-wait-actions">
        {until !== null ? <span className="fm-bot-item-pick-when" data-item-snooze-when="">{snoozeTime(until, now)}</span> : null}
        <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={onClose}>{label('bots.items.snooze.back')}</button>
        <button type="submit" className="fm-bot-button" data-item-snooze-set="" disabled={until === null}>{label('bots.items.snooze.menu')}</button>
      </span>
    </form>
  );
}

function ItemHeader({ item, now, send, actions }: {
  item: ShownItem; now: number; send: (write: () => BotSettingsWrite) => void; actions: ChipActions;
}) {
  const [waiting, setWaiting] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const bot = { id: item.owner.botId } as BotRecord;
  const snoozed = itemSnoozed({ status: item.status, snoozedUntil: item.snoozedUntil ?? null }, now);
  const snooze = (until: number | null) => item.othersLastEventId
    ? send(() => operationWrites.itemSnooze(bot, [{ item: item.uid, othersLastEventId: item.othersLastEventId! }], until))
    : undefined;
  const move = (status: string) => status === 'waiting'
    ? setWaiting(item.wait?.text ?? '')
    : send(() => operationWrites.itemStatus(bot, [item.uid], status));
  const picks: Pick[] = itemStatusChoices().map(({ status, name }) => ({
    id: status, title: name, on: status === item.status,
    // Waiting again edits what it waits on.
    disabled: status === item.status && status !== 'waiting', run: () => move(status),
  }));
  if (itemIsOpen(item.status) && item.othersLastEventId) {
    picks.push('separator', ...snoozeChoices(now).map((choice): Pick => ({
      id: `snooze-${choice.id}`, title: <>{choice.name}<span className="fm-bot-item-pick-when">{choice.when}</span></>,
      run: () => snooze(choice.at),
    })));
    picks.push({ id: 'snooze-pick', title: label('bots.items.snooze.pick'), run: () => setPicking(true) });
    if (snoozed) picks.push({ id: 'unsnooze', title: label('bots.items.snooze.unsnooze'), run: () => snooze(null) });
  }
  const ask = waitingAsk(item.title);
  const setWait = () => {
    const note = (waiting ?? '').trim();
    if (!note) return;
    setWaiting(null);
    send(() => operationWrites.itemStatus(bot, [item.uid], 'waiting', note));
  };
  return (
    <header className="fm-bot-item-header">
      <h2 className="fm-bot-item-title" title={item.title}>
        <span className="fm-bot-item-number">{itemNumber(item)}</span> {item.title}
      </h2>
      <div className="fm-bot-item-sub">
        <HeaderMenu label={itemStatusName(item.status)} data="status" picks={picks}
          trigger={<span className="fm-bot-item-status" data-status={item.status ?? undefined}>{itemStatusName(item.status)}</span>} />
        <span>{itemWhere(item)}{item.createdAt ? ` · ${snoozeTime(item.createdAt, now)}` : ''}</span>
      </div>
      {snoozed && item.snoozedUntil ? (
        <p className="fm-bot-item-sub" data-item-snoozed="">
          <span>{snoozedUntilLine(item.snoozedUntil, now)}</span>
          <button type="button" className="fm-bot-button fm-bot-button--ghost" data-item-unsnooze="" onClick={() => snooze(null)}>
            {label('bots.items.snooze.unsnooze')}
          </button>
        </p>
      ) : null}
      {waiting !== null ? (
        <form className="fm-bot-item-wait" data-item-wait="" onSubmit={(event) => { event.preventDefault(); setWait(); }}>
          <label className="fm-bot-item-ask" htmlFor={`wait-${item.uid}`}>{ask.title}</label>
          <input id={`wait-${item.uid}`} className="fm-bot-comment" autoFocus value={waiting} maxLength={ask.limit}
            placeholder={ask.placeholder} onChange={(event) => setWaiting(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setWaiting(null); }} />
          <span className="fm-bot-item-wait-actions">
            <button type="button" className="fm-bot-button fm-bot-button--ghost" onClick={() => setWaiting(null)}>{label('bots.items.wait.keep')}</button>
            <button type="submit" className="fm-bot-button" data-item-wait-set="" disabled={!waiting.trim()}>{label('bots.items.wait.confirm')}</button>
          </span>
        </form>
      ) : null}
      {picking ? <SnoozePicker now={now} onClose={() => setPicking(false)} onSnooze={(until) => { setPicking(false); snooze(until); }} /> : null}
      {item.links?.length ? <LinkChips links={item.links} actions={actions} /> : null}
    </header>
  );
}

/** Assignee, Chat and Done means (BotItemView's fields): who acts on it, with Orca's menu while it is open; the chat
 *  it came from, which opens (BotItemChatLink: the Home Chat when that chat was deleted). */
function ItemFields({ item, botName, homeChat, onOpenChat, send }: {
  item: ShownItem; botName: string; homeChat: string | null; onOpenChat: (sessionId: string) => void;
  send: (write: () => BotSettingsWrite) => void;
}) {
  const owner = { botId: item.owner.botId, name: item.owner.name };
  const assignee: ItemAssignee = item.assignee ?? { kind: 'bot', botId: owner.botId, name: owner.name };
  const who = assigneeName(item.assignee ?? null, owner, botName);
  const bot = { id: owner.botId } as BotRecord;
  const reassign = (to: { kind: 'bot'; botId: string } | { kind: 'owner' }) => send(() => operationWrites.itemReassign(bot, item.uid, to));
  const bots = item.bots?.length ? item.bots : [{ id: owner.botId, name: botName, paused: false }];
  const picks: Pick[] = [
    { id: 'owner', title: label('bots.items.assignee.you'), on: assignee.kind === 'owner', disabled: assignee.kind === 'owner',
      run: () => reassign({ kind: 'owner' }) },
    'separator',
    ...bots.map((other): Pick => {
      const on = assignee.kind === 'bot' && assignee.botId === other.id;
      return { id: `bot-${other.id}`, on, disabled: on, run: () => reassign({ kind: 'bot', botId: other.id }),
        title: <>{other.name}{other.paused ? <span className="fm-bot-item-pick-when">{label('bots.items.assignee.paused')}</span> : null}</> };
    }),
  ];
  const chat = item.chat.gone ? homeChat : (item.chat.id ?? (item.chat.home ? homeChat : null));
  const chatTitle = item.chat.home || item.chat.gone ? label('bots.items.homeChat') : (item.chat.title ?? label('bots.items.chatFallback'));
  const whoMark = assignee.kind === 'owner' ? <UserCircle aria-hidden="true" /> : null;
  return (
    <dl className="fm-bot-item-fields">
      <dt>{label('bots.items.field.assignee')}</dt>
      <dd>
        {itemIsOpen(item.status) ? (
          <HeaderMenu label={label('bots.items.assignee.pick', { name: who })} data="assignee" picks={picks}
            trigger={<span className="fm-bot-item-who">{whoMark}{who}</span>} />
        ) : <span className="fm-bot-item-who">{whoMark}{who}</span>}
      </dd>
      <dt>{label('bots.items.field.chat')}</dt>
      <dd>
        <button type="button" className="fm-bot-link fm-bot-item-chat" data-item-chat={chat ?? ''} disabled={!chat}
          title={item.chat.gone && chat ? label('bots.items.chatDeletedFallback') : undefined}
          onClick={() => { if (chat) onOpenChat(chat); }}>
          {item.chat.home || item.chat.gone ? <House aria-hidden="true" /> : <ChatCircle aria-hidden="true" />}{chatTitle}
        </button>
      </dd>
      {item.doneMeans ? (
        <>
          <dt>{label('bots.items.field.doneMeans')}</dt>
          <dd>{item.doneMeans}</dd>
        </>
      ) : null}
    </dl>
  );
}

/** Activity (BotItemActivityList): each event's line, oldest first; the asking comment holds the open question. A
 *  Waiting item's move to Waiting shows last as its card, what it waits on (BotItemWaitCard). */
/** A comment's images, as chat's strip with its viewer (BotItemCommentImages), and its stored files as chat's file cards
 *  (BotItemCommentFiles), read through the engine for `chat`. */
function CommentMedia({ event, chat }: { event: ItemEvent; chat: string | null }) {
  const blocks = useMemo(() => (event.images ?? []).map((image) => ({ type: 'image-ref' as const, path: image.path, alt: image.name })),
    [event.images]);
  const text = typeof event.data.text === 'string' ? event.data.text : '';
  return (
    <>
      {blocks.length ? (
        <NativeChatImageAttachments blocks={blocks} className="fm-bot-item-images"
          imageSrc={chat ? (block) => (block.path ? chatImageUrl(chat, block.path) : null) : null} />
      ) : null}
      {text ? <NativeChatTextAttachments content={text} sessionId={chat} /> : null}
    </>
  );
}

/** The events a long item shows at first, and each "Show earlier" adds. */
const ACTIVITY_PAGE = 30;

function Activity({ item, question, chat, visualChat, scroll }: {
  item: ItemRead; question: ReactNode; chat: string | null; visualChat: string | null; scroll: React.RefObject<HTMLDivElement | null>;
}) {
  const waitId = itemWaitEventId(item);
  const lines = item.events.map((event) => ({ event, line: itemEventLine(event, item) }))
    .filter((row) => row.line && row.event.id !== waitId);
  // The newest events, from the open question's at least; "Show earlier" brings the ones before (Orca's loadEarlier).
  const [first, setFirst] = useState(() => {
    const asked = lines.findIndex((row) => row.event.id === item.question?.eventId);
    return lines[Math.max(0, Math.min(lines.length - ACTIVITY_PAGE, asked === -1 ? lines.length : asked))]?.event.id;
  });
  const from = Math.max(0, lines.findIndex((row) => row.event.id === first));
  // What the user was reading stays where it was as the earlier events come in above it.
  const below = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = scroll.current;
    if (box && below.current !== null) box.scrollTop = box.scrollHeight - below.current;
    below.current = null;
  }, [first, scroll]);
  const earlier = () => {
    const box = scroll.current;
    below.current = box ? box.scrollHeight - box.scrollTop : null;
    setFirst(lines[Math.max(0, from - ACTIVITY_PAGE)]?.event.id);
  };
  const waitEvent = waitId ? item.events.find((event) => event.id === waitId) : undefined;
  const waitBy = waitEvent && waitEvent.actor.kind !== 'orca' ? itemActor(waitEvent, item) : null;
  return (
    <section className="fm-bot-item-activity" aria-label={label('bots.items.view.activity')}>
      <div className="fm-bot-section-title">{label('bots.items.view.activity')}</div>
      {!lines.some((row) => row.line!.comment) ? <p className="fm-bot-note">{label('bots.items.activity.noComments')}</p> : null}
      {from > 0 ? (
        <button type="button" className="fm-bot-link fm-bot-item-earlier" data-item-earlier="" onClick={earlier}>{label('bots.items.view.showEarlier')}</button>
      ) : null}
      {lines.slice(from).map(({ event, line }) => line!.comment ? (
        <div key={event.id} className="fm-bot-item-comment" data-item-event={event.id} role="article"
          aria-label={label('bots.items.activity.commentLabel', { name: line!.by, time: new Date(event.at).toLocaleString() })}>
          <b className="fm-bot-item-by">{line!.by}</b>
          {item.question?.eventId === event.id ? question : <AskedWords event={event}
            chat={visualChat} words={withoutStoreAttachmentRefs(line!.words)} />}
          <CommentMedia event={event} chat={chat} />
        </div>
      ) : (
        <p key={event.id} className="fm-bot-item-event" data-item-event={event.id}><b className="fm-bot-item-by">{line!.by}</b> {line!.words}</p>
      ))}
      {item.status === 'waiting' && item.wait ? (
        <div className="fm-bot-item-comment" role="article" aria-label={label('bots.items.activity.waitingOn')} data-item-wait-card="">
          <b className="fm-bot-item-by">{waitBy ?? label('bots.items.activity.waitingOn')}</b>
          {waitBy ? <span className="fm-bot-item-wait-on"><Hourglass aria-hidden="true" />{label('bots.items.activity.waitingOn')}</span> : null}
          <p className="fm-bot-item-words">{item.wait.text}</p>
        </div>
      ) : null}
    </section>
  );
}

/** Where the open item is in the group it opened from, and the item before and after it (BotPagePanel's walk). */
export type ItemStep = { place: { short: string; long: string; group: string } | null; previous: string | null; next: string | null };

/** The open item's place and the previous and next item (BotItemStepper), in the comment box's tool row. An arrow that
 *  goes disabled at an end leaves focus on the item, not on nothing. */
function Stepper({ walk, pane, onStep }: {
  walk: ItemStep; pane: React.RefObject<HTMLDivElement | null>; onStep: (uid: string) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  useEffect(() => {
    const doc = group.current?.ownerDocument;
    if (!doc) return;
    const active = doc.activeElement;
    if (hadFocus.current && (active === null || active === doc.body)) pane.current?.focus({ preventScroll: true });
    hadFocus.current = group.current?.contains(doc.activeElement) ?? false;
  });
  const arrow = (direction: 'previous' | 'next') => {
    const to = walk[direction];
    const name = label(direction === 'next' ? 'bots.items.view.next' : 'bots.items.view.previous');
    return (
      <button type="button" className="fm-bot-button fm-bot-button--ghost fm-bot-item-step" aria-label={name}
        title={walk.place ? `${name} · ${walk.place.long}` : name} data-item-step={direction} disabled={!to}
        onClick={() => { if (to) onStep(to); }}>
        {direction === 'next' ? <CaretDown aria-hidden="true" /> : <CaretUp aria-hidden="true" />}
      </button>
    );
  };
  return (
    <div className="fm-bot-item-stepper" role="group" ref={group} aria-label={walk.place?.group}
      onFocus={() => { hadFocus.current = true; }}>
      {walk.place ? <span className="fm-bot-item-place" aria-hidden="true" data-item-place="">{walk.place.short}</span> : null}
      {arrow('previous')}
      {arrow('next')}
    </div>
  );
}

/** One item, in the list's place, with "← Home" back to the list (BotItemPane, BotItemView). */
/** Where an ask's held picks live on this device (botItemHeldAnswersScope): the bot, the item and the ask. */
const heldKey = (botId: string, uid: string, askId: string) => `fire.bot-item-answers:${botId}:${uid}:${askId}`;

/** The picks a reload kept for this ask, one per line; a line answered since holds none. */
function readHeld(key: string, steps: ItemAskSteps): (string | null)[] | null {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (!Array.isArray(kept) || kept.length !== steps.lines.length) return null;
    return kept.map((pick, at) => (typeof pick === 'string' && pick && steps.lines[at]!.answered === null ? pick : null));
  } catch { return null; }
}

function writeHeld(key: string, picks: readonly (string | null)[] | null): void {
  try {
    if (picks?.some(Boolean)) window.localStorage.setItem(key, JSON.stringify(picks));
    else window.localStorage.removeItem(key);
  } catch { /* storage is optional: the picks stay while the item is open */ }
}

/** Orca's botItem chords inside the item (use-bot-item-chords.ts), at their default keys: Back (⌘[ on a Mac keyboard,
 *  Alt+← elsewhere), the previous and next item (⌘⌥↑ ↓, Ctrl+Alt off Mac). */
function itemChord(event: ReactKeyboardEvent): 'back' | 'previous' | 'next' | null {
  if (event.defaultPrevented || event.nativeEvent.isComposing) return null;
  if (appleKeyboard() ? modDown(event) && !event.altKey && !event.shiftKey && event.code === 'BracketLeft'
    : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key === 'ArrowLeft') return 'back';
  if (!modDown(event) || !event.altKey || event.shiftKey) return null;
  return event.key === 'ArrowDown' ? 'next' : event.key === 'ArrowUp' ? 'previous' : null;
}

/** The raster images a comment carries as images (Orca reads the rest as files). */
const COMMENT_IMAGE = /\.(?:png|jpe?g|gif|webp|bmp|ico)$/i;

/** A file attached in the comment box: uploading (no path yet), then stored in Orca's store for the item's chat. */
type Attached = { id: string; name: string; path: string | null; image: boolean };

/** A stored file as a comment's words name it: `@path`, quoted when it has a space. */
const fileRef = (path: string) => (/\s/.test(path) ? `@"${path.replace(/"/g, '\\"')}"` : `@${path}`);

/** One item, in the list's place, with "← Home" back to the list (BotItemPane, BotItemView). `waits`: the bot's
 *  automations as its page reads them, where a wait chip finds its card. */
export function BotItemView({ bot, uid: ref, asked = 0, revision, walk, onBack, onRead, onOpenChat, onStep, waits = [] }: {
  bot: TreeBot;
  /** The item's uid, or its number (an item link's). `asked`: how often a link asked for it. */
  uid: string; asked?: number;
  revision: unknown; walk: ItemStep | null; onBack: () => void; onOpenChat: (sessionId: string) => void;
  /** The item was read: its uid, which a number stood for. */
  onRead?: (uid: string) => void;
  onStep: (uid: string) => void; waits?: readonly BotPageAutomation[];
}) {
  const { item, failed, missing, retry, reread } = useBotItem<ShownItem>(bot.id, ref, `${String(revision)}:${asked}`);
  const uid = item?.uid ?? ref;
  useEffect(() => { if (item) onRead?.(item.uid); }, [item?.uid]); // eslint-disable-line react-hooks/exhaustive-deps -- once per item
  const [comment, setComment] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const folder = useBotFolder();
  // Each of Orca's owner writes, then the item read again; Orca's refusal in its own words.
  const send = (make: () => BotSettingsWrite) => {
    setSaid(null);
    try {
      void writeBot(bot.id, make()).then(reread, (error: Error) => setSaid(error.message));
    } catch (error) { setSaid((error as Error).message); }
  };
  // The files attached in the box go with the next comment sent from it: images as its images, the rest as `@path`s.
  const [attached, setAttached] = useState<Attached[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const takeFiles = () => {
    const ready = attached.filter((file) => file.path);
    setAttached((was) => was.filter((file) => !file.path));
    return { images: ready.filter((file) => file.image).map((file) => file.path!),
      refs: ready.filter((file) => !file.image).map((file) => fileRef(file.path!)) };
  };
  const post = (text: string, questionId?: string, images?: readonly string[]) =>
    send(() => operationWrites.itemComment(record(bot), uid, text, questionId, images));
  const now = Date.now();
  const pane = useRef<HTMLDivElement>(null);
  // A several-question ask's picks, held until they go as one comment, and kept on this device across a reload; a new
  // ask starts afresh.
  const steps = item ? itemAskSteps(item) : null;
  const storeKey = steps ? heldKey(bot.id, uid, steps.askId) : null;
  const stored = useMemo(() => (storeKey && steps ? readHeld(storeKey, steps) : null), [storeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- read once per ask
  const [kept, setKept] = useState<HeldAnswers | null>(null);
  const held: HeldAnswers | null = steps ? (kept?.askId === steps.askId ? kept : {
    askId: steps.askId, picks: stored ?? steps.lines.map(() => null), skipped: [], reopened: null }) : null;
  const keep = (next: HeldAnswers | null) => {
    setKept(next);
    if (storeKey) writeHeld(storeKey, next?.picks ?? null);
  };
  const sendHeld = (picks: (string | null)[], words?: string, images?: readonly string[]) => {
    if (!steps) return;
    post(heldAnswersText(steps, picks, words), steps.askId, images);
    keep(null);
  };
  // A pick fills its line (the same quick reply again clears it, unless `toggle` is off: a pick-several line's Next);
  // the one that fills the last open line sends them all.
  const pick = (index: number, words: string, toggle = true) => {
    if (!steps || !held) return;
    const picks = held.picks.map((was, at) => (at === index ? (toggle && was === words ? null : words) : was));
    const done = steps.lines.every((line, at) => line.answered !== null || picks[at] || held.skipped.includes(at));
    if (done && picks[index]) sendHeld(picks);
    else keep({ ...held, picks, reopened: null });
  };
  // What the box replies to (BotItemReplyingTo): a several-question ask's open line, else the waiting line; × hides it.
  const target = item ? itemReplyTarget(item) : null;
  const shownAt = steps && held ? shownLine(steps, held) : undefined;
  const quote = steps && held ? (shownAt === undefined ? null : steps.lines[shownAt]!.line) : target?.line ?? null;
  const quoteKey = quote ? `${steps?.askId ?? target?.eventId}:${quote}` : null;
  const [hidden, setHidden] = useState<string | null>(null);
  const replying = quote !== null && hidden !== quoteKey;
  const uploading = attached.some((file) => !file.path);
  const hasFiles = attached.some((file) => file.path);
  const submit = () => {
    const words = comment.trim();
    if ((!words && !hasFiles) || uploading) return;
    setComment('');
    const { images, refs } = takeFiles();
    const text = [words, ...refs].filter(Boolean).join(' ');
    if (steps && held) {
      // Enter answers the line "Replying to" names, as a pick does; with it hidden, the words go now with the picks.
      // Files make it a comment of its own now, with the picks held so far.
      if (replying && shownAt !== undefined && !images.length && !refs.length) pick(shownAt, words);
      else if (held.picks.some(Boolean)) sendHeld(held.picks, text, images);
      else post(text, undefined, images);
      return;
    }
    post(text, replying ? target?.eventId : undefined, images);
  };
  // The item's chat takes the uploads, as Orca's box stages them for it (use-bot-item-comment-attachments.ts): its own
  // chat, the Home Chat for a home item; none once that chat was deleted.
  const attachChat = item && !item.chat.gone ? (item.chat.id ?? (item.chat.home ? bot.homeChat ?? null : null)) : null;
  const readChat = item ? (item.chat.id ?? bot.homeChat ?? null) : null;
  const attach = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (!attachChat) return;
    for (const file of files) {
      const id = crypto.randomUUID();
      setAttached((was) => [...was, { id, name: file.name, path: null, image: COMMENT_IMAGE.test(file.name) }]);
      void uploadAgentSessionAttachment(attachChat, file, file.name).then(
        (stored) => setAttached((was) => was.map((at) => (at.id === id ? { ...at, path: stored.path } : at))),
        (error: Error) => {
          setAttached((was) => was.filter((at) => at.id !== id));
          setSaid(error.message);
        });
    }
  };
  const actions: ChipActions = {
    openChat: onOpenChat,
    openFile: folder ? (path) => { if (!openBotFile(folder, path)) setSaid(label('bots.items.link.fileOutside', { path })); } : null,
    waits,
    cancelWait: (id) => send(() => operationWrites.automationDelete(id)),
  };
  const chord = (event: ReactKeyboardEvent) => {
    const which = itemChord(event);
    if (!which) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (which === 'back') onBack();
    else if (walk?.[which]) onStep(walk[which]!);
  };
  // The item opens on its open question, else on its newest event, as Orca's does (useScrollToInitialBotItemQuestion,
  // useBotTranscriptFollow); at the end, it stays there as events come in.
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const atEnd = useRef(false);
  const reveal = () => {
    const box = scroll.current;
    if (!box) return;
    const question = box.querySelector('[data-item-question]')?.closest('[data-item-event]');
    const header = box.querySelector('.fm-bot-item-header');
    if (question && header) box.scrollTop += question.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    else box.scrollTop = box.scrollHeight;
  };
  useLayoutEffect(reveal, [item?.uid, asked]); // eslint-disable-line react-hooks/exhaustive-deps -- once as it opens, and per link
  useEffect(() => {
    const box = scroll.current;
    if (!box || !end.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => { atEnd.current = entry!.isIntersecting; }, { root: box });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [item?.uid]);
  const newest = item?.events.at(-1)?.id;
  useLayoutEffect(() => {
    if (scroll.current && atEnd.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [newest]);
  return (
    <div className="fm-bot-item" data-bot-item={uid} ref={pane} tabIndex={-1} onKeyDownCapture={chord}>
      <div className="fm-bot-item-back">
        <button type="button" className="fm-bot-button fm-bot-button--ghost" data-item-back="" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />{label('bots.items.tab')}
        </button>
      </div>
      {!item ? (
        <div className="fm-bot-scroll fm-bot-item-scroll">
          {missing ? <p className="fm-bot-note" role="alert" data-bot-item-missing={ref}>That item isn't on this computer.</p>
            : failed
              ? <p className="fm-bot-note" role="alert">Couldn't read this item. <button type="button" className="fm-bot-link" data-item-retry="" onClick={retry}>Try again</button></p>
              : <p className="fm-bot-note" role="status" data-item-loading="">{label('bots.items.view.loading')}</p>}
        </div>
      ) : (
        <div className="fm-bot-scroll fm-bot-item-scroll" data-item-shown="" ref={scroll}>
          <ItemHeader item={item} now={now} send={send} actions={actions} />
          {item.description ? <p className="fm-bot-item-words">{item.description}</p> : null}
          {(item.status === 'done' || item.status === 'canceled') && item.closeNote ? (
            <div className="fm-bot-item-inset">
              <p className="fm-bot-item-close" data-item-close-note="">{closeNoteLead(item.status)} <span>{item.closeNote}</span></p>
            </div>
          ) : null}
          <ItemFields item={item} botName={bot.name} homeChat={bot.homeChat ?? null} onOpenChat={onOpenChat} send={send} />
          <Activity key={item.uid} scroll={scroll} item={item} chat={readChat} visualChat={attachChat} question={item.question ? (steps && held ? (
            <QuestionSteps question={item.question} chat={attachChat} steps={steps} held={held} onPick={pick}
              onSkip={(index, on) => keep({ ...held, skipped: on ? [...held.skipped, index] : held.skipped.filter((at) => at !== index),
                picks: on ? held.picks.map((was, at) => (at === index ? null : was)) : held.picks, reopened: null })}
              onChange={(index) => keep({ ...held, reopened: index })} onSend={() => sendHeld(held.picks)} />
          ) : <QuestionCard question={item.question} chat={attachChat} onAnswer={(text) => post(text, item.question?.eventId)} />) : null} />
          <div ref={end} aria-hidden="true" />
        </div>
      )}
      {item && said ? <p className="fm-bot-note" role="alert">{said}</p> : null}
      {/* The box stays while the next item is read, so a focused arrow keeps its place (BotItemNavRow). */}
      {item || walk ? (
        <form className="fm-bot-item-box" data-surface-human-only="" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          {item && replying ? (
            <div className="fm-bot-item-replying" data-item-replying="">
              <button type="button" className="fm-bot-item-replying-show" aria-label={label('bots.items.comment.replyingToShow', { question: quote })}
                title={label('bots.items.comment.showQuestion')} onMouseDown={(event) => event.preventDefault()} onClick={reveal}>
                <span className="fm-bot-dot" aria-hidden="true" />
                <span className="fm-bot-item-replying-words">{label('bots.items.comment.replyingTo')} <span>{quote}</span></span>
              </button>
              <button type="button" className="fm-bot-item-replying-hide" aria-label={label('bots.items.comment.hideReplyingTo')}
                data-item-replying-hide="" onMouseDown={(event) => event.preventDefault()} onClick={() => setHidden(quoteKey)}>
                <X aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {item && attached.length ? (
            <ul className="fm-bot-item-attached">
              {attached.map((file) => (
                <li key={file.id} className="fm-bot-item-chip" data-item-attached={file.path ? 'stored' : 'uploading'}>
                  <FileText aria-hidden="true" />
                  <span className="fm-bot-item-chip-name">{file.path ? file.name : label('components.native-chat.composer.uploadingFile', { name: file.name })}</span>
                  <button type="button" className="fm-bot-item-replying-hide" aria-label={label('components.native-chat.composer.removeAttachment')} title={file.name}
                    onClick={() => setAttached((was) => was.filter((at) => at.id !== file.id))}>
                    <X aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {item ? (
            <textarea className="fm-bot-comment fm-bot-item-box-text" value={comment} rows={2} aria-label={label('bots.items.comment.label')}
              placeholder={commentPlaceholder(replying ? (steps && shownAt !== undefined ? { replies: steps.lines[shownAt]!.replies.length > 0 }
                : target) : null, bot.name)} data-item-comment-box=""
              onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); } }} />
          ) : null}
          <div className="fm-bot-item-tools">
            {item && attachChat ? (
              <>
                <button type="button" className="fm-bot-button fm-bot-button--ghost" aria-label={label('components.native-chat.composer.attach')} title={label('components.native-chat.composer.attach')}
                  data-item-attach="" onClick={() => fileInput.current?.click()}>
                  <Paperclip aria-hidden="true" />
                </button>
                {/* Orca's box takes any file; a page has <input type=file multiple>, hidden behind the button. */}
                <input ref={fileInput} type="file" multiple className="fm-attach-input" tabIndex={-1} aria-hidden="true"
                  data-item-attach-input="" onChange={attach} />
              </>
            ) : null}
            {walk ? <Stepper walk={walk} pane={pane} onStep={onStep} /> : null}
            {item ? (
              <button type="submit" className="fm-bot-button" data-item-comment-send="" disabled={(!comment.trim() && !hasFiles) || uploading}>
                {label('bots.items.comment.submit')}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
