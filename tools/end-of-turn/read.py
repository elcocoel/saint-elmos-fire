"""The table: ``read.py <folder of results.json and times/> <name of the machine>`` prints it, and every turn in a line of its own."""
import json
import statistics
import sys
from bisect import bisect_left
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
folder, machine = Path(sys.argv[1]), sys.argv[2]
result = json.loads((folder / "results.json").read_text(encoding="utf-8"))
events, faults = {}, []
for file in sorted((folder / "times").glob("*.jsonl")):
    rows = []
    for line in file.read_text(encoding="utf-8").splitlines():
        try:
            rows.append(json.loads(line))
        except ValueError:
            pass  # cut off when its program was ended
    shift = next((r["wall"] - r["at"] for r in rows if "wall" in r), None)
    for r in rows:
        if r["what"] == "FAULT":
            faults.append(f"{r['on']}: {r['error']}")
        elif "s" in r and shift is not None:
            events.setdefault(r["what"], []).append({**r, "from": r["at"] + shift, "to": r["at"] + shift + r["s"]})
for rows in events.values():
    rows.sort(key=lambda r: r["from"])
starts = {what: [r["from"] for r in rows] for what, rows in events.items()}


def of(what, a, b):
    """What began between two moments."""
    if what not in events:
        return []
    return events[what][bisect_left(starts[what], a):bisect_left(starts[what], b)]


turns = []
series = result["series"]
flat = [(s, i, t) for s in series for i, t in enumerate(s["turns"])]
for n, (s, i, t) in enumerate(flat):
    said, last = t["began"] / 1000, t["ended"] / 1000
    until = flat[n + 1][2]["began"] / 1000 if n + 1 < len(flat) else last + 600
    row = {"run": s["voice"], "load": s["load"], "sentence": s["sentence"], "turn": i, "machine": t.get("machine"), "calm": t.get("calm")}
    ends = [e for e in of("the turn ends", said, until) if e["from"] > last - 0.5]
    if ends:
        end = ends[0]
        hears = [h for h in of("hearing", said, end["from"]) if h["to"] > last]
        asks = [e for e in of("end of turn asked", said, end["from"] + 0.001)]
        mine = asks[-end["asks"]:] if end["asks"] else []
        row |= {"asks": end["asks"], "sure": end["sure"], "turn ends": end["from"] - last, "asks before": len(asks) - len(mine), "asking": sum(e["s"] for e in mine)}
        if hears:
            row |= {"words": hears[-1]["to"] - last, "hearing": hears[-1]["s"]}
            beside = [e["s"] for e in mine if any(h["from"] < e["to"] and h["to"] > e["from"] for h in hears)]
            after = [e["s"] for e in mine if not any(h["from"] < e["to"] and h["to"] > e["from"] for h in hears)]
            row |= {"ask beside the listener": statistics.median(beside) if beside else None, "ask in Fire": statistics.median(after) if after else None}
        if mine:
            row |= {"first ask": mine[0]["from"] - last, "ask, processors": statistics.median(e["cpu"] / max(e["s"], 1e-4) for e in mine)}
        # How far behind: the machine's clock minus the sound handled, against the quiet second before the sentence.
        before, during = [[e["from"] - e["handled"] for e in of("sound", a, b)] for a, b in ((said - 1, said), (last, end["from"] + 0.3))]
        if before and during:
            row["behind"] = max(0.0, max(during) - min(before))
    row["on screen"], row["text"] = t["words"], t["text"]
    turns.append({k: round(v, 4) if isinstance(v, float) else v for k, v in row.items()})
(folder / "turns.json").write_text(json.dumps({"machine": machine, "chip": result["machine"], "system": result["system"], "kinds": result.get("kinds"), "alone": result["alone"], "turns": turns,
                                               "faults": result["notes"] + faults}, indent=0), encoding="utf-8")
print(f"## {machine}: {result['machine']}\n\n{result['system']}. {result['name']}. Seconds; the middle and the worst of the counted turns, the first left out. From the last sound.\n")
print("By itself, Fire closed (one ask): " + json.dumps(result["alone"]) + "\n")
print(f"{result.get('kinds') or ''}\n")
COLUMNS = ["asks", "ask beside the listener", "ask in Fire", "ask, processors", "first ask", "words", "turn ends", "behind", "asking", "hearing", "on screen", "asks before"]
print("| Fire | Load | Sentence | n | " + " | ".join(COLUMNS) + " |\n|" + "---|" * (len(COLUMNS) + 4))
for key in dict.fromkeys((t["run"], t["load"], t["sentence"]) for t in turns):
    mine = [t for t in turns if (t["run"], t["load"], t["sentence"]) == key and t["turn"] > 0]
    cells = []
    for c in COLUMNS:
        got = [t[c] for t in mine if t.get(c) is not None]
        shape = "{:.0f}" if c.startswith("asks") else "{:.3f}" if c.startswith("ask ") else "{:.2f}"
        cells.append(f"{shape.format(statistics.median(got))}, {shape.format(max(got))}" if got else "–")
    print(f"| {' | '.join(key)} | {len(mine)} | " + " | ".join(cells) + " |")
for name, one in result["alone"].items():
    if name[0].isdigit() and one["processors"] > int(name[0]) + 0.15:
        faults.append(f"{name}: the hold did not hold, {one['processors']} processors used")
for key in dict.fromkeys(t["run"] for t in turns if t["run"][0].isdigit()):
    used = [t["ask, processors"] for t in turns if t["run"] == key and "ask, processors" in t]
    if used and statistics.median(used) > int(key[0]) + 0.15:
        faults.append(f"{key}: the hold did not hold in Fire, {statistics.median(used)} processors used")
for fault in result["notes"] + faults:
    print("\nFAULT", fault)
print("\nEvery turn:")
for t in turns:
    print(json.dumps(t))
for run, log in (result.get("log") or {}).items():
    print(f"\nFire's log, {run}:")
    print("\n".join(log))
