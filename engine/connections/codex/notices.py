"""What Codex says itself about a chat, in its own words: the chat was shortened, a warning, another model than the one
chosen, a review that begins and ends. The words are those of its terminal and of ``codex exec``."""
from __future__ import annotations
from saint_elmo_kit.notice import notice_part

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
    if method=='model/rerouted':return notice_part(f"model rerouted: {params.get('fromModel')} -> {params.get('toModel')}")
    return None
