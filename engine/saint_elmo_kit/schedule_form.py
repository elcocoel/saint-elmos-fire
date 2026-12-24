"""What the shared automation form (world/homes/orca/automations.json) says about when a job runs, as a cron expression.

The form is one for every app: Orca's automations and an app's own scheduled jobs send the same fields.
"""

from __future__ import annotations

import re

FIELDS = frozenset({"frequency", "weekDay", "clock", "minute", "cron"})
FREQUENCIES = ("hourly", "daily", "weekdays", "weekly", "custom")
DAYS = {"daily": "*", "weekdays": "1-5"}
CLOCK = re.compile(r"([01]\d|2[0-3]):([0-5]\d)")


def cron(form: dict, *, custom=None) -> str:
    """ValueError, in the person's words, for what can't be a schedule. `custom` reads the free text; without it that is
    a cron expression of five parts."""
    frequency = form.get("frequency")
    if frequency not in FREQUENCIES:
        raise ValueError("Choose how often the automation runs.")
    if frequency == "custom":
        text = str(form.get("cron") or "")
        if custom:
            return custom(text)
        if len(text.split()) != 5:
            raise ValueError("Enter a cron expression with five parts, such as 0 9 * * 1-5.")
        return " ".join(text.split())
    if frequency == "hourly":
        minute = str(form.get("minute", "0"))
        if not (minute.isascii() and minute.isdigit()) or int(minute) > 59:
            raise ValueError("Choose a minute from 0 to 59.")
        return f"{int(minute)} * * * *"
    clock = CLOCK.fullmatch(str(form.get("clock") or ""))
    if not clock:
        raise ValueError("Enter a time, such as 09:00.")
    days = DAYS.get(frequency)
    if days is None:
        days = str(form.get("weekDay") or "")
        if days not in "0123456" or len(days) != 1:
            raise ValueError("Choose a day of the week.")
    return f"{int(clock[2])} {int(clock[1])} * * {days}"
