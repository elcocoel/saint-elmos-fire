"""What Codex says itself about a chat, in its own words: the chat was shortened, a warning, another model than the one
chosen, a review that begins and ends, where the chat's goal stands. The words are those of its terminal and of ``codex exec``."""
from __future__ import annotations
from saint_elmo_kit.notice import notice_part
from saint_elmo_kit.task_list import tasks_part

COMPACTED='Context compacted'
#: Codex's terminal leaves out that its own safety review said yes.
APPROVED='Automatic approval review approved ('
WARNINGS=('warning','guardianWarning')
#: How many threads' warnings from before anybody listened are kept.
THREADS=50


def of_item(item):
    """The part one finished item adds to its turn, live or from the chat's file; None for every other item."""
    kind=item.get('type')
    if kind=='contextCompaction':return notice_part(COMPACTED,'compaction')
    if kind=='enteredReviewMode':return notice_part(f">> Code review started: {item.get('review') or item.get('user_facing_hint') or ''} <<")
    if kind=='exitedReviewMode':return notice_part('<< Code review finished >>')
    return None


def of_message(method,params):
    """The part one of the app-server's notifications adds; None for every other."""
    if method in WARNINGS:
        words=params.get('message')
        return None if method=='guardianWarning' and str(words).startswith(APPROVED) else notice_part(words,'warning')
    if method=='turn/plan/updated':return tasks_part(params.get('plan'),title='step',explanation=params.get('explanation'))
    if method=='model/rerouted':return notice_part(f"model rerouted: {params.get('fromModel')} -> {params.get('toModel')}")
    return None


#: Codex's words for where a goal stands (its ``goal_display.rs``).
GOAL={'active':'active','paused':'paused','blocked':'stalled','usageLimited':'usage limited','budgetLimited':'limited by budget','complete':'complete'}
GOAL_CLEARED='Goal cleared'


def tokens(count):
    """A count as Codex's status writes it: 950, 1.2K, 258K."""
    if count<1000:return str(count)
    scaled,unit=next((count/size,unit) for size,unit in ((1e12,'T'),(1e9,'B'),(1e6,'M'),(1e3,'K')) if count>=size*.9995 or unit=='K')
    said=f'{scaled:.{2 if scaled<10 else 1 if scaled<100 else 0}f}'
    return (said.rstrip('0').rstrip('.') if '.' in said else said)+unit


def elapsed(seconds):
    """How long, as Codex writes it: 45s, 30m, 1h 30m, 2d 23h 42m."""
    seconds=max(0,int(seconds or 0));hours,minutes=divmod(seconds//60,60)
    if seconds<3600:return f'{minutes}m' if minutes else f'{seconds}s'
    if hours>=24:return f'{hours//24}d {hours%24}h {minutes}m'
    return f'{hours}h {minutes}m' if minutes else f'{hours}h'


def of_goal(goal):
    """What Codex says when a goal is set or changed: where it stands, what it is, how long and how much it took."""
    said=[f"Objective: {goal['objective']}"]
    if goal.get('timeUsedSeconds'):said.append(f"Time: {elapsed(goal['timeUsedSeconds'])}.")
    if goal.get('tokenBudget') is not None:said.append(f"Tokens: {tokens(goal.get('tokensUsed') or 0)}/{tokens(goal['tokenBudget'])}.")
    return f"Goal {GOAL.get(goal['status'],goal['status'])}\n{' '.join(said)}"
