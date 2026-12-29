"""Write what compare.py and walk.mjs measured into Fire's entries: fill.py <speech_parts.json> <machine there> <run> <parts.json> [results.json]

``as it is`` becomes "before", ``rules`` the times that count; the middle and the worst, in seconds."""
import json
import statistics
import sys

file, machine, run, measured, *turns = sys.argv[1:]
data = json.load(open(file, encoding="utf-8"))


def pair(values):
    return [float(f"{v:.3g}") for v in (statistics.median(values), max(values))]


def put(where, rows):
    row = {how: pair(v) for how in ("alone", "busy") if (v := rows.get(("rules", how)))}
    row["before"] = {how: pair(v) for how in ("alone", "busy") if (v := rows.get(("as it is", how)))}
    where[machine] = {**row, "run": run}


found = {}
for r in json.load(open(measured, encoding="utf-8"))["rows"]:
    found.setdefault(r["part"], {})[r["way"], r["beside"]] = r["every"]["seconds"]
for part, rows in found.items():
    if ("rules", "alone") in rows:
        put(data["parts"][part].setdefault("times", {}), rows)
if turns:
    rows = {}
    for t in json.load(open(turns[0], encoding="utf-8"))["turns"]:
        if t["sentence"] == "long" and t["round"] and t["words"] is not None and not any("heard as" in n for n in t["note"]):
            rows.setdefault(tuple(t["way"].split(", ")), []).append(t["words"])
    put(data["turns"], rows)
with open(file, "w", encoding="utf-8") as out:
    out.write(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
