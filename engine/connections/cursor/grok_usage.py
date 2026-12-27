"""What is used of the plan Grok Build runs on, for Fire's usage bar: its own answer to ``_x.ai/account/usage``."""
from saint_elmo_kit import usage as shape

METHOD = "_x.ai/account/usage"
LENGTHS = {"weekly": shape.WEEK_MINUTES, "monthly": shape.MONTH_MINUTES}


def plan_limits(said):
    """The plan's share, as a week's or a month's when it says which, else under its own word for it. None for an account
    without a plan of its own (a team's, a key's), which gives no share."""
    if not isinstance(said, dict) or said.get("kind") != "planUsage":
        return None
    period = said.get("period") if said.get("period") in LENGTHS else None
    if (window := shape.window(said.get("usedPercent"), LENGTHS.get(period, 0), said.get("resetsAtMs"))) is None:
        return None
    return shape.limits("grok", **({period: window} if period else {"buckets": [{**window, "name": "Plan"}]}))
