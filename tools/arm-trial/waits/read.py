"""Where the seconds went: ``read.py <folder of results.json and times/> <name of the machine>`` prints the tables and writes waits.json."""
import json
import statistics
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
folder, machine = Path(sys.argv[1]), sys.argv[2]
result = json.loads((folder / "results.json").read_text(encoding="utf-8"))
events, faults = [], []


def lines(file):
    out = []
    for line in file.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            pass  # cut off when its program was ended
    return out


files = {f: lines(f) for f in sorted((folder / "times").glob("*.jsonl"))}
anchors = {f: next((r["wall"] - r["at"] for r in rows if isinstance(r, dict) and "wall" in r), None) for f, rows in files.items()}
known = [a for a in anchors.values() if a is not None]
one = statistics.median(known) if known and max(known) - min(known) < 0.2 else None  # one clock for all programs, or each its own
usage = []
for f, rows in files.items():
    shift = one if one is not None else anchors[f]
    if shift is None:
        continue
    if f.name.startswith("usage"):
        usage += [(r[0] + shift, r[1]) for r in rows if isinstance(r, list)]
        continue
    pid = int(f.stem.split("-")[1])
    for r in rows:
        if r["what"] == "FAULT":
            faults.append(f"{r['on']}: {r['error']}")
        elif "s" in r:
            events.append({**r, "from": r["at"] + shift, "to": r["at"] + shift + r["s"], "pid": pid})
events.sort(key=lambda r: r["from"])
usage.sort(key=lambda r: r[0])
gaps = {}
for i, (at, row) in enumerate(usage):
    gaps[i] = min(1.0, at - usage[i - 1][0]) if i else 0.25


def of(what, a, b):
    return [e for e in events if e["what"] == what and e["to"] > a and e["from"] < b]


def held(a, b, names):
    """The processors each kind of program held on average between two moments."""
    total, time = {}, 0
    for i, (at, row) in enumerate(usage):
        if at - gaps[i] / 2 < a or at - gaps[i] / 2 > b:
            continue
        time += gaps[i]
        for pid, name, used in row:
            kind = names.get(str(pid)) or name
            total[kind] = total.get(kind, 0) + used
    return {k: round(v / time, 2) for k, v in sorted(total.items(), key=lambda x: -x[1]) if v / time > 0.03} if time else {}


rows = []
series = result["series"]
for i, one_series in enumerate(series):
    a = one_series["began"] / 1000
    b = series[i + 1]["began"] / 1000 if i + 1 < len(series) else a + 3600
    names = result.get("programs", {}).get(one_series["voice"], {})
    for h in [e for e in events if e["what"] == "hearing" and a <= e["from"] < b]:
        A, B = h["from"], h["to"]
        asked = next((e for e in of("asked the listener's program", A, B) if e["from"] >= A - 0.01), None)
        hears = next((e for e in of("the listener hears", A, B) if asked and e["from"] >= asked["from"] - 0.02), None)
        live = [e for e in of("the listener hears", A - 30, B) if hears and e["to"] <= hears["from"] + 0.02 and e["to"] > A - 20]
        ends = of("end of turn asked", A, B)
        row = {"run": one_series["voice"], "sentence": one_series["sentence"], "sound": h["sound"], "hearing": h["s"], "from": round(A, 3)}
        if asked and hears:
            row |= {"wait for the listener": asked["from"] - A, "handing over": hears["from"] - asked["from"], "the listener works": hears["s"],
                    "its processors": hears["cpu"] / max(hears["s"], 0.001), "handing back": max(0, asked["to"] - hears["to"]), "engine takes it": max(0, B - asked["to"])}
        if live:
            row |= {"live pass before": live[-1]["s"], "its sound": live[-1]["sound"], "it ended after the cut": live[-1]["to"] - A}
        row |= {"end of turn asked, times": len(ends), "end of turn, seconds": sum(min(e["to"], B) - max(e["from"], A) for e in ends),
                "one asking": statistics.median([e["s"] for e in ends]) if ends else None,
                "end of turn, processors": statistics.median([e["cpu"] / max(e["s"], 0.001) for e in ends]) if ends else None,
                "asked over, after the cut": max((e["to"] for e in ends), default=A) - A, "programs": held(A, B, names)}
        rows.append({k: round(v, 3) if isinstance(v, float) else v for k, v in row.items()})
(folder / "waits.json").write_text(json.dumps({"machine": machine, "chip": result["machine"], "faults": result["notes"] + faults, "log": result.get("log"),
                                               "alone": result.get("alone"), "series": series, "hearings": rows}, indent=0), encoding="utf-8")
STEPS = ["sound", "hearing", "wait for the listener", "handing over", "the listener works", "its processors", "handing back", "engine takes it", "live pass before",
         "end of turn asked, times", "end of turn, seconds", "one asking", "end of turn, processors", "asked over, after the cut"]
print(f"## Where the seconds of hearing go: {machine}\n\n{result['machine']}. {result['name']}. Middle of the counted turns; the first hearing of each row is left out.\n")
print("| Fire | Sentence | n | " + " | ".join(STEPS) + " |\n|" + "---|" * (len(STEPS) + 3))
for run, sentence in dict.fromkeys((r["run"], r["sentence"]) for r in rows):
    mine = [r for r in rows if (r["run"], r["sentence"]) == (run, sentence)][1:]
    cells = [[r[s] for r in mine if r.get(s) is not None] for s in STEPS]
    print(f"| {run} | {sentence} | {len(mine)} | " + " | ".join(f"{statistics.median(c):.2f}" if c else "–" for c in cells) + " |")
    kinds = {}
    for r in mine:
        for k, v in r["programs"].items():
            kinds.setdefault(k, []).append(v)
    print(f"| | | | processors held meanwhile: {', '.join(f'{k} {sum(v) / len(mine):.2f}' for k, v in sorted(kinds.items(), key=lambda x: -sum(x[1]))[:9])} |")
print("\nBy itself, Fire closed:", json.dumps(result.get("alone")))
for fault in result["notes"] + faults:
    print("FAULT", fault)
print("\nEvery hearing:")
for r in rows:
    print(json.dumps(r))
for run, log in (result.get("log") or {}).items():
    print(f"\nFire's log, {run}:")
    print("\n".join(log))
