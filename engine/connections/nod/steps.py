"""What Nod did in a turn: its thoughts, its tools and what its commands printed.

Nod keeps them per turn and hands them out at ``/api/trust/entries/<turn>/steps`` (``src/server/ledger.ts``), for a running
turn as for an old one. A command's output has a path of its own and is asked for when its row is opened.
"""
from __future__ import annotations

from saint_elmo_kit.tool_facts import OUTPUT_MAX

PAGE = 200
#: Steps one turn can bring: a runaway turn doesn't hold the chat up.
MOST = 1000


async def read_steps(native, turn, known=()):
    """The turn's steps, oldest first. The last page already known is read again: a command in it may have ended."""
    kept = list(known[:max(0, (len(known) - 1) // PAGE * PAGE)])
    while len(kept) < MOST:
        answer = await native.request("GET", f"/api/trust/entries/{turn}/steps?offset={len(kept)}")
        found = answer.get("steps") if isinstance(answer, dict) else None
        if not isinstance(found, list):
            return list(known)
        kept += [step for step in found if isinstance(step, dict) and isinstance(step.get("at"), str)]
        if not found or len(kept) >= int(answer.get("total") or 0):
            break
    return kept


def step_parts(steps, running):
    """Each step as (its time, its part). A model call is counted elsewhere, and a reply is the message itself."""
    seen = {}
    for step in steps:
        kind, title = step.get("kind"), str(step.get("title") or "").strip()
        if kind not in ("note", "tool", "action") or not title:
            continue
        nth = seen[step["at"], kind] = seen.get((step["at"], kind), 0) + 1
        ident = f"{kind}-{step['at']}" + (f"-{nth}" if nth > 1 else "")
        if kind == "note":
            yield step["at"], {"kind": "reasoning", "id": ident, "content": title}
            continue
        command = step.get("command") or {}
        said = str(command.get("command") or step.get("detail") or "")
        call = {"toolCallId": command.get("id") or ident, "toolName": "execute" if command else "tool",
                "displayName": title, "invocationMessage": title, "toolInput": said, "confirmed": "not-needed"}
        state = command.get("state")
        if state == "running" and running:
            call.update(status="running")
        elif state in ("running", "interrupted"):
            call.update(status="cancelled", reason="skipped")
        else:
            call.update(status="completed", success=step.get("failed") is not True, pastTenseMessage=title, content=[])
        yield step["at"], {"kind": "toolCall", "toolCall": call}


async def command_output(native, ident):
    """What one command printed, as ``x-saint-elmo/toolDetail`` answers it; None when it printed nothing."""
    answer = await native.request("GET", f"/api/trust/commands/{ident}")
    text = ((answer or {}).get("command") or {}).get("output")
    if not isinstance(text, str) or not text.strip("\n"):
        return None
    return {"text": text[:OUTPUT_MAX], "partial": len(text) > OUTPUT_MAX}


__all__ = ["command_output", "read_steps", "step_parts"]
