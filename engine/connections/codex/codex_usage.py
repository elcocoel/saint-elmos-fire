"""Codex's usage in Fire's one shape: its plan's limits, and its tokens per day."""
import re

from saint_elmo_kit import usage as shape

SIGNED_OUT = re.compile(r"authentication required|not (?:signed|logged) in", re.I)
#: A window is known by its length, as Orca reads them: 5 hours is the session, 7 days the week.
LENGTHS = {shape.SESSION_MINUTES: "session", shape.WEEK_MINUTES: "weekly"}


def merged(known, update):
    """Codex's rolling update holds only what it has: the rest of the last reading stands."""
    return {**(known or {}), **{key: value for key, value in (update or {}).items() if value is not None}}


def limits(snapshot):
    """A RateLimitSnapshot as one provider's limits; None when the plan has none."""
    snapshot, windows = snapshot or {}, {}
    for native, place in (("primary", "session"), ("secondary", "weekly")):
        window = snapshot.get(native)
        if not isinstance(window, dict):
            continue
        minutes = window.get("windowDurationMins")
        place = next((name for length, name in LENGTHS.items() if minutes is not None and abs(minutes - length) <= 1), place)
        length = minutes or next(length for length, name in LENGTHS.items() if name == place)
        resets = window.get("resetsAt")
        windows.setdefault(place, shape.window(window.get("usedPercent"), length, resets * 1000 if resets else None))
    own = snapshot.get("individualLimit")
    if not windows and isinstance(own, dict) and own.get("limit") != "unlimited" and shape.number(own.get("remainingPercent")) is not None:
        windows["monthly"] = shape.window(max(0, 100 - own["remainingPercent"]), shape.MONTH_MINUTES,
                                          own["resetsAt"] * 1000 if own.get("resetsAt") else None)
    credits, extra = snapshot.get("credits"), None
    if isinstance(credits, dict) and credits.get("hasCredits"):
        try:
            balance = float(credits.get("balance"))
        except (TypeError, ValueError):
            balance = None
        if balance is not None or credits.get("unlimited"):
            extra = {"enabled": True, "disabledReason": None, "resetsAt": None, "unit": "credits", "balance": balance or 0,
                     "unlimited": credits.get("unlimited") is True}
    return shape.limits("codex", **windows, plan=snapshot.get("planType"), extra=extra)


def reports(result):
    """account/usage/read as the usageReport of Stats & Usage."""
    summary = result.get("summary") or {}
    days = [{"date": day["startDate"], "count": day["tokens"]} for day in result.get("dailyUsageBuckets") or []
            if isinstance(day.get("startDate"), str) and shape.number(day.get("tokens")) is not None][-366:]
    seconds = shape.number(summary.get("longestRunningTurnSec"))
    found = shape.report("Overview", shape.metrics(
        tokens=summary.get("lifetimeTokens"), peakTokens=summary.get("peakDailyTokens"), streak=summary.get("longestStreakDays"),
        currentStreak=summary.get("currentStreakDays"), longestTurn=None if seconds is None else seconds * 1000),
        **({"activity": days, "activityUnit": "tokens"} if days else {}))
    if found:
        yield "overview", found


class Usage:
    def __init__(self, bridge):
        self.bridge, self.snapshot = bridge, None
        bridge.host.requests["x-saint-elmo/accountUsage"] = self.answer

    async def answer(self, _conn, _params):
        try:
            result = await self.bridge.app.rpc.call("account/rateLimits/read", {"excludeResetCreditDetails": True})
        except RuntimeError as exc:
            if SIGNED_OUT.search(str(exc)):
                self.snapshot = None
                return shape.account(refused="Nobody is signed in to Codex.")
            raise
        self.snapshot = result.get("rateLimits")
        return shape.account(limits(self.snapshot))

    def heard(self, method, params):
        """Codex's own word that something changed: a new reading in a turn, or another account."""
        if method == "account/rateLimits/updated":
            known = merged(self.snapshot, params.get("rateLimits"))
            before, now = limits(self.snapshot), limits(known)
            if now and {**now, "updatedAt": 0} != {**(before or {}), "updatedAt": 0}:
                self.snapshot = known
                self.tell(usage=shape.account(now))
        elif method == "account/updated" or method == "account/login/completed" and params.get("success") is not False:
            self.snapshot = None
            self.tell()

    def tell(self, **fields):
        self.bridge.host.notify("x-saint-elmo/usageChanged", {"channel": "ahp-root://", **fields})
