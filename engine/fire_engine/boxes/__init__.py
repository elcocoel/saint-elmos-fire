"""Voice boxes that download themselves.

* ``recipes/*.json``: what each box is, as data (pinned files with size and sha256, its venv, named setup steps, its
  self-check, its licences);
* ``download.py``: one file, the way Orca's ModelManager downloads a speech model (ported);
* ``runner.py``: a box from nothing to ready, one at a time: staged in ``.partial``, every hash checked before the move,
  its venv and steps, its self-check, then its receipt;
* ``receipts.py``: the receipt, and whether a box is available here;
* ``routes.py``: ``POST /api/voice-boxes/<id>/download|cancel``, ``GET /api/voice-boxes/downloads``;
* ``python -I engine/fire_engine/boxes/__main__.py install|remove|adopt|check|fetch-uv``: the same, before an engine runs.

Everything the runner itself needs is stdlib only, so the Swift shell can build the core box with uv's bare Python.
"""
