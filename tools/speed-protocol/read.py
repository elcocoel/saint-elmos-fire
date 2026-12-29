"""The tables: ``read.py <folder of results.json, parts.json and times/> <name of the machine>``."""
import json
import statistics
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
folder, machine = Path(sys.argv[1]), sys.argv[2]
if machine == "pack":  # every number in the log itself, so nothing has to be kept anywhere else
    import base64
    import lzma
    whole = {name: json.loads((folder / name).read_text(encoding="utf-8")) for name in ("results.json", "steps.json", "parts.json") if (folder / name).exists()}
    text = base64.b64encode(lzma.compress(json.dumps(whole).encode())).decode()
    print("\n".join(f"PACK {text[i:i + 900]}" for i in range(0, len(text), 900)))
    raise SystemExit
result = json.loads((folder / "results.json").read_text(encoding="utf-8"))
events, faults, usage = [], [], []


def lines(file):
    for line in file.read_text(encoding="utf-8").splitlines():
        try:
            yield json.loads(line)
        except ValueError:
            pass  # cut off when its program was ended


files = {f: list(lines(f)) for f in sorted((folder / "times").glob("*.jsonl"))}
anchors = {f: next((r["wall"] - r["at"] for r in rows if isinstance(r, dict) and "wall" in r), None) for f, rows in files.items()}
known = [a for a in anchors.values() if a is not None]
one = statistics.median(known) if known and max(known) - min(known) < 0.2 else None  # one clock for all programs, or each its own
for f, rows in files.items():
    shift = one if one is not None else anchors[f]
    if shift is None:
        continue
    if f.name.startswith("usage"):
        usage += [(r[0] + shift, r[1]) for r in rows if isinstance(r, list)]
        continue
    for r in rows:
        if r["what"] == "FAULT":
            faults.append(f"{r['on']}: {r['error']}")
        elif "s" in r:
            events.append({**r, "from": r["at"] + shift, "to": r["at"] + shift + r["s"]})
events.sort(key=lambda r: r["from"])
usage.sort(key=lambda r: r[0])
by = {}
for e in events:
    by.setdefault(e["what"], []).append(e)


def of(what, a, b):
    return [e for e in by.get(what, []) if e["to"] > a and e["from"] < b]


def held(a, b):
    """The processors each kind of program held on average between two moments."""
    names, total, time, before = result.get("programs", {}), {}, 0, None
    for at, row in usage:
        if before is not None and before >= a - 0.13 and at <= b + 0.13:
            time += at - before
            for pid, name, used in row:
                kind = names.get(str(pid)) or name
                total[kind] = total.get(kind, 0) + used
        before = at
    return {k: v / time for k, v in total.items()} if time else {}


for t in result["turns"]:
    a, b = t["began"] / 1000, t["ended"] / 1000
    heard = [e for e in of("hearing", a, b) if e["from"] >= a]
    if not heard:
        continue
    h = heard[-1]
    A, B = h["from"], h["to"]
    asked = next((e for e in of("asked the listener's program", A, B) if e["from"] >= A - 0.01), None)
    works = next((e for e in of("the listener hears", A, B) if asked and e["from"] >= asked["from"] - 0.05), None)
    asks = [e for e in of("end of turn asked", a, b) if e["from"] >= a]
    model = of("end of turn, its model", a, b)
    after = [e for e in asks if e["to"] > A]
    t["steps"] = {
        "hearing": h["s"], "wait for the listener": asked["from"] - A if asked else None, "the listener works": works["s"] if works else None,
        "its processors": works["cpu"] / max(works["s"], 0.001) if works else None, "asks in the turn": len(model), "asks after the cut": len(after),
        "one ask, model": statistics.median([e["s"] for e in model]) if model else None,
        "ask, processors": statistics.median([e["cpu"] / max(e["s"], 0.001) for e in model]) if model else None,
        "main line held after the cut": sum(min(e["to"], B) - max(e["from"], A) for e in after if e["from"] < B),
        "engine held": held(A, B).get("fire_engine"),
    }


(folder / "steps.json").write_text(json.dumps([t.get("steps") for t in result["turns"]]), encoding="utf-8")


def cell(values, worst=False):
    values = [v for v in values if isinstance(v, (int, float)) and v == v]
    return "–" if not values else f"{statistics.median(values):.2f}" + (f" / {max(values):.2f}" if worst else "")


print(f"## {machine}\n\n{result['machine']}, {result['system']}. {result['name']}.\n\n### Whole turns in Fire: seconds, middle (and worst) of the turns that count\n")
print("From the last sound of the sentence until the words are shown, and until the answer sounds. *Less than as it is*: the middle of the differences within each round.\n")
STEPS = ["hearing", "wait for the listener", "the listener works", "its processors", "asks in the turn", "asks after the cut", "one ask, model", "ask, processors", "main line held after the cut", "engine held"]
for sentence in dict.fromkeys(t["sentence"] for t in result["turns"]):
    mine = [t for t in result["turns"] if t["sentence"] == sentence and t["round"]]
    whole = [t for t in mine if t["words"] is not None and not any("heard as" in n for n in t["note"])]
    base = {t["round"]: t for t in whole if t["way"] == "as it is"}
    print(f"\n| {sentence} | n | words | less than as it is | sound | " + " | ".join(STEPS) + " | texts |\n|" + "---|" * (len(STEPS) + 6))
    for way in dict.fromkeys(t["way"] for t in mine):
        rows = [t for t in whole if t["way"] == way]
        less = [base[t["round"]]["words"] - t["words"] for t in rows if t["round"] in base]
        print(f"| {way} | {len(rows)} of {sum(t['way'] == way for t in mine)} | {cell([t['words'] for t in rows], True)} | {cell(less)} | {cell([t['sound'] for t in rows], True)} | "
              + " | ".join(cell([t.get("steps", {}).get(s) for t in rows], s in ("wait for the listener", "one ask, model")) for s in STEPS) + f" | {len({t['text'] for t in rows})} |")
    print(f"\nWhat was heard: {json.dumps(sorted({t['text'] for t in whole}))}")
if (folder / "parts.json").exists():
    parts = json.loads((folder / "parts.json").read_text(encoding="utf-8"))
    print("\n### The parts by themselves: middle / worst")
    for name in dict.fromkeys(r["part"] for r in parts["rows"]):
        rows = [r for r in parts["rows"] if r["part"] == name]
        keys = [k for k in rows[0] if k not in ("part", "way", "turns", "answers", "different answers", "every")]
        keys += [k for r in rows for k in r if isinstance(r[k], list) and k not in keys and k != "answers"]
        keys = list(dict.fromkeys(keys))
        print(f"\n**{name}**\n\n| | n | " + " | ".join(keys) + " | answers |\n|" + "---|" * (len(keys) + 3))
        for r in rows:
            print(f"| {r['way']} | {r['turns']} | " + " | ".join(f"{r[k][0]:.3f} / {r[k][1]:.3f}" if k in r else "–" for k in keys) + f" | {r['different answers']} |")
    faults += parts["notes"]
print()
for made in [e for e in events if e["what"].endswith(" made")]:
    print(f"- {made['what']}: ONNX Runtime {made['version']}, {made['settings']}")
for fault in dict.fromkeys(result["notes"] + faults):
    print("- FAULT", fault)
for line in result.get("log") or []:
    print("- Fire's log:", line)
