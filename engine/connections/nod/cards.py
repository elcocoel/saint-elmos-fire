"""A card Nod answers with (``message.presentation``) as Markdown and pictures.

The words and their order are Nod's own plain-text form of a card, ``presentationText`` in its ``src/shared/presentation.ts``:
what a Telegram or WhatsApp reader gets for the same card. A comparison is a table and a list's rows are list items.
"""
from __future__ import annotations


def _said(*parts, by=" · "):
    return by.join(str(part) for part in parts if part)


def _facts(rows):
    return [f"- {row['label']}: {row['value']}" for row in rows or []]


def _place(point):
    return _said(point.get("time"), point.get("place"), point.get("note"), by=" ")


def _items(value):
    for item in value["items"]:
        route = item.get("route") or {}
        way = _said(f"{_place(route['from'])} → {_place(route['to'])}",
                    route.get("middle") and "via " + ", ".join(route["middle"]), by=" ") if route else ""
        where = item.get("location")
        yield "- " + _said(f"**{item['title']}**", item.get("badge"), (item.get("status") or {}).get("label"), item.get("sub"),
                           ", ".join(item.get("tags") or []), _said(item.get("value"), item.get("valueSub"), by=" "), way,
                           route.get("duration"), where and _map(where), item.get("url"))
        for stop in route.get("stops") or []:
            yield "  - " + _said(stop.get("label"), stop.get("place"), stop.get("detail"))
        for line in (item.get("warning"), item.get("detail")):
            if line:
                yield "  - " + line
        for journey in item.get("journeys") or []:
            yield "  - " + _said(journey.get("label"), journey.get("summary"))
            for leg in journey["legs"]:
                yield "    - " + _said(leg.get("name"), f"{_place(leg['from'])} → {_place(leg['to'])}", leg.get("detail"))
                if leg.get("after"):
                    yield "    - " + leg["after"]
        yield from ("  " + line for line in _facts(item.get("facts")))


def _map(place):
    at = f"{place['latitude']}/{place['longitude']}"
    return f"https://www.openstreetmap.org/?mlat={place['latitude']}&mlon={place['longitude']}#map=15/{at}"


def _schedule(value):
    for item in value["items"]:
        yield "- " + _said(item.get("day"), _said(item.get("start"), item.get("end"), by="–"), item.get("title"),
                           item.get("detail"), "Clash" if item.get("clash") else "")


def _fact_card(value):
    if value.get("status"):
        yield value["status"]["label"]
    yield from _facts([value["reference"]] if value.get("reference") else [])
    for stat in value.get("stats") or []:
        yield "- " + _said(f"{stat['label']}: {stat['value']}", stat.get("sub"))
    yield from _facts(value.get("items"))
    action = value.get("action")
    if action and str(action["url"]).startswith("https://"):
        yield _said(action.get("label"), action["url"], by=": ")


def _compare(value):
    columns = [column if isinstance(column, dict) else {"label": column} for column in value["columns"]]
    if value.get("verdict"):
        yield value["verdict"]
        yield ""

    def row(cells):
        return "| " + " | ".join(str(cell).replace("|", "\\|").replace("\n", " ") for cell in cells) + " |"

    yield row(["", *(_said(column["label"], column.get("sub"), "(pick)" if n == value.get("winner") else "", by=" ")
                     for n, column in enumerate(columns))])
    yield "|" + " --- |" * (len(columns) + 1)
    for line in value["rows"]:
        yield row([line["label"], *line["values"]])
    yield ""
    yield from (f"{column['label']}: {column['url']}" for column in columns if column.get("url"))


def _draft(value):
    state = {"draft": "Draft, not sent", "sent": "Sent"}.get(value["status"], "Scheduled")
    yield _said(state, value.get("via"), value.get("when"))
    for label, line in (("From", value.get("from")), ("To", ", ".join(value["to"])),
                        ("Cc", ", ".join(value.get("cc") or [])), ("Subject", value.get("subject"))):
        if line:
            yield f"- {label}: {line}"
    yield ""
    yield value["body"]
    if value.get("attachments"):
        yield "Attachments: " + ", ".join(value["attachments"])
    if value.get("open"):
        yield value["open"]


def _diagram(value):
    labels = [node["label"] for node in value["nodes"]]
    names = {node["id"]: node["label"] if labels.count(node["label"]) == 1 else f"{node['label']} ({node['id']})"
             for node in value["nodes"]}
    for node in value["nodes"]:
        yield "- " + _said(names[node["id"]], node.get("detail"), by=": ")
    for edge in value["edges"]:
        yield "- " + _said(f"{names[edge['from']]} → {names[edge['to']]}", edge.get("label"), by=": ")


def _chart(value):
    yield from (value[axis] for axis in ("xLabel", "yLabel") if value.get(axis))
    unit = f" {value['unit']}" if value.get("unit") else ""
    for series in value["series"]:
        yield f"- {series['label']}: " + "; ".join(f"{point['label']}: {point['value']}{unit}" for point in series["points"])


def _places(value):
    for place in value["places"]:
        yield "- " + _said(place["name"], place.get("description"), _map(place), place.get("url"))


def _booking(value):
    for venue in (value, *(value.get("alternatives") or [])):
        yield f"**{venue['name']}** · {venue['status']}"
        yield from _facts(venue.get("facts"))
        yield from ("- " + note for note in venue.get("notes") or [])
        if rating := venue.get("rating"):
            yield "- " + _said(f"Rating: {rating['value']}/{rating['scale']}", f"{rating['sourceLabel']}: {rating['url']}",
                               rating.get("summary"))
        if venue.get("url"):
            yield venue["url"]


def _flight_end(point):
    return _said(point["airport"], point.get("date"), point.get("time"), point.get("timeZone"),
                 point.get("terminal") and f"Terminal {point['terminal']}")


def _flights(value):
    for option in value["options"]:
        state = {"booked": "Booked", "unknown": "Booking status unknown"}.get(option.get("status"))
        reference = option.get("bookingReference")
        yield "- " + _said(f"**{option['label']}**", state, reference and f"Booking reference: {reference}", option.get("price"),
                           option.get("baggage"), "Recommended" if option.get("recommended") and not state else "",
                           option.get("url"))
        for journey in option["journeys"]:
            yield "  - " + _said(journey.get("label"), journey.get("duration"))
            for leg in journey["segments"]:
                yield "    - " + _said(_said(leg.get("airline"), leg.get("flightNumber"), by=" "), leg.get("cabin"),
                                       leg.get("duration"), f"{_flight_end(leg['departure'])} → {_flight_end(leg['arrival'])}")


def _seats(value):
    yield from (value[key] for key in ("aircraft", "flight") if value.get(key))
    if value.get("coverage"):
        yield f"Coverage: {value['coverage']['scope']} · {value['coverage']['description']}"
    best = value.get("recommended") or {}
    for section in value["sections"]:
        yield _said(section.get("name"), section.get("deck"))
        for row in section["rows"]:
            groups = ("; ".join("Empty position" if not seat else _said(
                seat["label"], seat.get("status"), seat.get("note"), seat.get("price"),
                "Recommended" if (section.get("id"), seat["label"]) == (best.get("sectionId"), best.get("seatLabel")) else "")
                for seat in group) for group in row["groups"])
            yield f"- Row {row['label']}: " + " | aisle | ".join(groups)


BODIES = {"items": _items, "schedule": _schedule, "facts": _fact_card, "compare": _compare, "draft": _draft, "diagram": _diagram,
          "chart": _chart, "map": _places, "booking": _booking, "flights": _flights, "seats": _seats,
          "image": lambda value: [value["alt"]], "pass": lambda value: [value["body"]],
          "apps": lambda value: ["Connect in Apps: " + ", ".join(value["services"])],
          "bug-report": lambda value: [value["summary"]]}


def card_text(value) -> str:
    """A card in words; "" for one Nod itself has no words for, or of a kind this list doesn't know."""
    body = BODIES.get(value.get("type")) if isinstance(value, dict) else None
    if body is None:
        return ""
    try:
        lines = [f"**{value['title']}**", *(value[key] for key in ("caption", "asOf") if value.get(key)), ""]
        if value["type"] == "items" and value.get("label"):
            lines.append(value["label"])
        lines += [*body(value), ""]
        if value.get("note"):
            lines += [value["note"], ""]
        lines += [f"- {source['label']}: {source['url']}" for source in value.get("sources") or []]
    except (KeyError, TypeError, AttributeError):  # a newer Nod's card of another shape: its title is still said
        return f"**{value['title']}**" if isinstance(value.get("title"), str) else ""
    return "\n".join(_breaks(lines)).strip()


def _breaks(lines):
    """Two plain lines under each other stay two lines in Markdown; lists, tables and gaps break by themselves."""
    for n, line in enumerate(lines):
        after = lines[n + 1] if n + 1 < len(lines) else ""
        plain = line and after and not line.lstrip().startswith(("- ", "|")) and not after.lstrip().startswith("|")
        if plain and after.lstrip().startswith("- "):
            yield line
            yield ""
        else:
            yield line + "  " if plain else line


def card_pictures(value) -> list[tuple[str, str]]:
    """The pictures a card shows, as Nod's file ids with their words. A picture on the web stays a link in the text."""
    if not isinstance(value, dict):
        return []
    held = [value] if value.get("type") == "image" else []
    for venue in (value, *(value.get("alternatives") or [])) if value.get("type") == "booking" else ():
        held += venue.get("photos") or []
    rows = value.get("items") if value.get("type") == "items" else value.get("columns") if value.get("type") == "compare" else []
    held += [row["image"] for row in rows or [] if isinstance(row, dict) and isinstance(row.get("image"), dict)]
    return [(one["artifactId"], str(one.get("alt") or "Picture")) for one in held if isinstance(one, dict) and one.get("artifactId")]


__all__ = ["card_pictures", "card_text"]
