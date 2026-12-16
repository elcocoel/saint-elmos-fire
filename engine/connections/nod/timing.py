"""Translate the schedule editor's wall time to Nod's HTTP timing fields."""
from datetime import date, datetime, time, timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from saint_elmo_kit.host import INVALID_PARAMS, RpcError


FREQUENCIES = {
    "daily": ("*", "*"),
    "weekdays": ("*", "1-5"),
    "weekends": ("*", "0,6"),
    "weekly": ("*", None),
    "monthly": (None, "*"),
}
TIMING_FIELDS = {"frequency", "date", "time", "weekDay", "monthDay", "timeZone"}


def wire_stamp(value):
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def timing_input(args):
    error = RpcError(INVALID_PARAMS, "Choose a valid schedule time and time zone.")
    try:
        zone = ZoneInfo(args.get("timeZone"))
    except (ValueError, TypeError, ZoneInfoNotFoundError):
        raise error from None
    frequency = args.get("frequency")
    if frequency == "custom" and args.keys() == {"frequency", "timeZone"}:
        return {"timeZone": zone.key}
    clock = args.get("time")
    if not isinstance(clock, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock):
        raise error
    wall_time = time.fromisoformat(clock)
    if frequency == "once" and args.keys() == {"frequency", "date", "time", "timeZone"}:
        try:
            day = date.fromisoformat(args["date"])
            if day.isoformat() != args["date"]:
                raise ValueError
            wall = datetime.combine(day, wall_time)
            instants = {wall.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc) for fold in (0, 1)}
        except (ValueError, TypeError, OverflowError):
            raise error from None
        instants = [instant for instant in instants if instant.astimezone(zone).replace(tzinfo=None) == wall]
        if not instants:
            raise RpcError(INVALID_PARAMS, "This time does not occur on that date in this time zone.")
        if len(instants) != 1:
            raise RpcError(INVALID_PARAMS, "This time occurs twice on that date. Choose another time.")
        when = instants[0]
        return {"runAt": wire_stamp(when), "timeZone": zone.key}
    if not isinstance(frequency, str) or frequency not in FREQUENCIES:
        raise error
    day_field = {"weekly": "weekDay", "monthly": "monthDay"}.get(frequency)
    if args.keys() != {"frequency", "time", "timeZone"} | ({day_field} if day_field else set()):
        raise error
    day = args.get(day_field)
    day_pattern = r"[0-6]" if frequency == "weekly" else r"[1-9]|[12][0-9]|3[01]"
    if day_field and (not isinstance(day, str) or not re.fullmatch(day_pattern, day)):
        raise error
    month_day, week_day = FREQUENCIES[frequency]
    cron = f"{wall_time.minute} {wall_time.hour} {month_day or day} * {week_day or day}"
    return {"cron": cron, "timeZone": zone.key}
