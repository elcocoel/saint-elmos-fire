"""Ideas on Nod's Scheduled page, with connected-app suggestions only."""
from hashlib import sha256

# Pinned Nod 0.9.8: src/web/components/schedule-ideas.tsx.
COMMON = (
    ("Remind me to plan my week", "Fridays", None),
    ("Recap what we worked on this week", "Fridays", None),
    ("Remind me to send my invoices", "Every month", None),
    ("Brief me on my day", "Weekday mornings", "googlecalendar"),
    ("List the emails that need my reply", "Weekdays", "gmail"),
    ("Summarize the Slack threads that mention me", "Every evening", "slack"),
    ("Remind me what’s still open in Notion", "Fridays", "notion"),
    ("Sum up what moved in my Linear issues", "Weekdays", "linear"),
)


async def idea_rows(read):
    personal = await read("/api/schedules/ideas", optional=True)
    apps = await read("/api/apps", optional=True)
    connected = {app["slug"] for app in apps or [] if app.get("status") == "connected" and app.get("slug")}
    native = [
        (idea.get("title"), idea.get("when"), idea.get("app"))
        for idea in (personal or {}).get("ideas", [])
        if not idea.get("app") or idea["app"] in connected
    ][:2]
    common = sorted(COMMON, key=lambda item: item[2] is None)
    seen = set()
    for title, when, app in [*native, *common]:
        if not isinstance(title, str) or not title.strip() or not isinstance(when, str) or not when.strip():
            continue
        key = title.casefold()
        if key in seen or (app and app not in connected):
            continue
        seen.add(key)
        yield "idea:" + sha256(key.encode()).hexdigest()[:16], {"name": title, "prompt": title, "cadence": when}
        if len(seen) == 3:
            return
