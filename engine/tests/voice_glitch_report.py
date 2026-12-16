"""Compare complete fixed-corpus measurement runs; emit the listening page and paired metrics."""
from html import escape
import json
from statistics import median
from urllib.parse import quote

from measure_voice_glitches import CORPUS, ROOT, edit_count, words


def rows(folder):
    found = {}
    for path in sorted(folder.glob("*/*.json")):
        row = json.loads(path.read_text())
        if row["source"] != CORPUS[row["id"] - 1]:
            raise ValueError(f"Unexpected corpus at {path}")
        expected = words(" ".join(seg["text"] for seg in row["segments"]))
        row["words"] = len(expected)
        row["errors"] = edit_count(expected, words(row["heard"]))
        row["wer"] = row["errors"] / max(1, len(expected))
        found[(row["box"], row["id"])] = row
    return found


def ratio(row):
    return row["seconds"] / row["chars"] if row["chars"] else 0


def baseline_medians(before):
    return {box: median(ratio(r) for (name, _), r in before.items() if name == box and r["seconds"] and r["chars"])
            for box in sorted({box for box, _ in before})}


def flags(row, base, after):
    labels = []
    if row["faults"]:
        labels.append("render fault")
    if row["errors"]:
        labels.append("words")
    if ratio(row) > 2 * base + 1e-5:
        labels.append("long")
    if row["silence"] > 1.5:
        labels.append("silence")
    if row["tone"] > 1.5:
        labels.append("tone")
    if any(t["hit"] for seg in row["segments"] for t in seg["tokens"]):
        labels.append("token cap")
    if after and any(abs(seg["seconds"] - len(seg["text"]) * base * 2) < .00015 for seg in row["segments"]):
        labels.append("audio cap")
    if row["wav"] and not any(c.isalpha() for c in row["source"]):
        labels.append("bare marker")
    return labels


def score(r, flags_):
    time = f'{r["first_audio"]:.2f}' if r["first_audio"] is not None else '—'
    return (f'{r["errors"]}/{r["words"]} ({r["wer"]:.0%}) · {ratio(r)*1000:.0f} · '
            f'{r["silence"]:.2f}/{r["tone"]:.2f} · {time} · {", ".join(flags_) or "clear"}')


def compare():
    before, after = (rows(ROOT / phase) for phase in ("before", "after"))
    if not before or before.keys() != after.keys():
        raise RuntimeError("Matching before and after results are required for every box and text")
    medians = baseline_medians(before)
    md = ["## Measurements", "", "Per cell, values are word edits/reference words (WER), milliseconds per character, "
          "longest silence/tone in seconds, first audio in seconds and flags. An intentionally silent reply has no first audio. "
          "With an empty reference, each inserted word counts as one error.", ""]
    html = ['<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
            '<title>Voice glitches · before and after</title><style>:root{color-scheme:light dark;font:16px system-ui}body{max-width:78em;margin:2em auto;padding:0 1em}article{border-top:1px solid gray;padding:1em 0}pre{white-space:pre-wrap;font:inherit}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,19em),1fr));gap:1em}audio{max-width:100%}summary{cursor:pointer}nav{display:flex;gap:1em}</style>',
            '<h1>Voice glitches</h1><p>Each pair uses the same reply and voice. Press play to listen.</p>'
            '<p>Scores show word edits/reference words (error rate), milliseconds per character, longest silence/tone '
            'in seconds, seconds to first audio, and flags. Expand a transcript to see what the voice received.</p><nav>',
            *(f'<a href="#{b}">{escape(b)}</a>' for b in medians), '</nav>']
    flagged_sections, other_sections = [], []
    failures, totals = [], []
    matched = []
    for box, base in medians.items():
        ids = [i for b, i in before if b == box]
        if sorted(ids) != list(range(1, len(CORPUS) + 1)):
            raise ValueError(f"{box}: incomplete corpus")
        head = [f"### {box}", "", f'Voice `{before[box, ids[0]]["voice"]}`. Baseline median {base*1000:.2f} ms/char.', "",
                "| Reply | Before | After |", "|---|---|---|"]
        flagged_cards, other_cards = [], []
        counts = [0, 0]
        worse = 0
        times = [[], []]
        for i in ids:
            old, new = before[box, i], after[box, i]
            if old["voice"] != new["voice"]:
                raise ValueError(f"{box}/{i}: changed voice")
            a, b = flags(old, base, False), flags(new, base, True)
            counts[0] += bool(a)
            counts[1] += bool(b)
            if new["wer"] > old["wer"]:
                failures.append(f"{box} {i:02}: {old['wer']:.1%} → {new['wer']:.1%}")
                worse += 1
            if new["faults"]:
                failures.append(f"{box} {i:02}: {new['faults']}")
            source = old["source"]
            md_text = escape(source).replace("\n", "<br>").replace("|", "&#124;").replace("*","&#42;").replace("`","&#96;")
            head.append(f"| {i:02} {md_text} | {score(old, a)} | {score(new, b)} |")
            card = [f'<article id="{box}-{i:02}"><h4>Reply {i:02}</h4><pre>{escape(source)}</pre><section>']
            for index, (r, phase, labels) in enumerate(((old,"before",a), (new,"after",b))):
                if r["first_audio"] is not None:
                    times[index].append(r["first_audio"])
                card.append(f'<div><strong>{phase.title()}</strong><p>{escape(score(r, labels))}</p>')
                if r["wav"]:
                    url = quote(f"{phase}/{box}/{i:02}.wav")
                    card.append(f'<audio preload="none" controls src="{url}"></audio>')
                else:
                    card.append('<p>No audio emitted.</p>')
                inputs = " | ".join(seg["text"] for seg in r["segments"])
                card.append(f'<details><summary>Model input and transcript</summary><p>{escape(inputs)}</p><p>Heard: {escape(r["heard"])}</p></details></div>')
            card.append('</section></article>')
            (flagged_cards if b else other_cards).append("\n".join(card))
        flagged_sections.extend([f'<h3 id="{box}">{escape(box)} ({len(flagged_cards)})</h3>', *flagged_cards])
        other_sections.extend([f'<details><summary>{escape(box)} ({len(other_cards)})</summary>', *other_cards, '</details>'])
        totals.append((box, *counts, worse, *(median(t) for t in times)))
        audible = [(before[box, i]["first_audio"], after[box, i]["first_audio"]) for i in ids
                   if before[box, i]["wav"] and after[box, i]["wav"]]
        if audible:
            matched.append(f"{box} {median(a for a, _ in audible):.2f} → {median(b for _, b in audible):.2f}s "
                           f"({len(audible)} replies)")
        md.extend([*head, ""])
    overview = ["| Box | Flagged before | Flagged after | Replies with worse WER | Median first audio before | Median first audio after |",
                "|---|---:|---:|---:|---:|---:|", *(f"| {b} | {x} | {y} | {w} | {t:.2f}s | {u:.2f}s |" for b,x,y,w,t,u in totals)]
    overview.extend(["", "On the same replies audible in both passes, median first audio was "
                     + ", ".join(matched) + "."])
    html.extend([f'<h2 id="remaining">Remaining flagged replies ({sum(t[2] for t in totals)})</h2>', *flagged_sections,
                 '<h2>Replies clear after the change</h2>', *other_sections])
    (ROOT / "index.html").write_text("\n".join(html) + "</html>\n")
    report = ROOT / "REPORT.md"
    intro = report.read_text().split("## Measurements")[0] if report.exists() else "# Voice glitches\n\n"
    report.write_text(intro.rstrip() + "\n\n" + "\n".join(md[:2]+overview+[""]+md[2:]) + "\n")
    if sum(t[2] for t in totals) >= sum(t[1] for t in totals):
        failures.append("flagged count did not drop")
    return failures


if __name__ == "__main__":
    import sys
    errors = compare()
    print("\n".join(errors) or "All measured word errors and flags passed")
    sys.exit(bool(errors))
