"""Nod stores standing rules as a single owner preferences document."""
from hashlib import sha256
import re


PREFERENCES = "/api/preferences"
BULLET = re.compile(r"^([ \t]*(?:[-*+]|[0-9]+\.)[ \t]+)(\S.*)$")


def spans(document):
    """Keep prose paragraphs and continuation lines together, preserving untouched bytes."""
    start = end = 0
    marker = ""
    offset = 0
    for line in document.splitlines(keepends=True):
        content = line.rstrip("\r\n")
        bullet = BULLET.fullmatch(content)
        if end > start and (not content.strip() or (bullet and not content.startswith((" ", "\t")))):
            yield start, end, marker
            start = end
        if content.strip():
            if end == start:
                start = offset
                marker = bullet[1] if bullet else ""
            end = offset + len(content)
        offset += len(line)
    if end > start:
        yield start, end, marker


def rule_rows(document):
    revision = sha256(document.encode()).hexdigest()
    for index, (start, end, marker) in enumerate(spans(document)):
        text = document[start + len(marker):end].strip()
        yield f"nod~rules:{revision}:{index}", {"text": text, "name": text.splitlines()[0], "group": "Rules"}
