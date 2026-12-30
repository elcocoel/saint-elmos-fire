#!/usr/bin/env python3
"""Fire host worker entry: Nemotron Unified on the graphics card (Windows and Linux; fire_engine/boxes/graphics.py)."""

from desktop_speech import asr

if __name__ == "__main__":
    raise SystemExit(asr("unified", graphics=True))
