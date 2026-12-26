"""One file downloaded the way Orca's ModelManager does it (fire_engine/boxes/download.py; Orca's model-manager-download-
resume, -download-error, -stream-cleanup and speech-model-download-response tests, ported): HTTPS only, Range resume with
Orca's 206 / 200 / 416 rules, retries and their limits, cancel at once, and the sha256 as the authority."""

from __future__ import annotations

import threading
import time

import pytest

from boxes_fakes import FakeServer, Reply, sha
from fire_engine.boxes import download as dl

URL = "https://huggingface.co/org/repo/resolve/" + "a" * 40 + "/model.bin?download=true"
DATA = bytes(range(256)) * 40  # 10,240 bytes


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    waits: list[float] = []
    monkeypatch.setattr(dl.Abort, "wait", lambda self, s: waits.append(s) or self.aborted)
    return waits


def fetch(server, dest, size=len(DATA), abort=None, progress=None):
    dl.download_file_with_retry(URL, dest, size, opener=server, abort=abort or dl.Abort(), on_progress=progress)


def test_a_whole_file_downloads_and_its_hash_is_checked(tmp_path):
    server = FakeServer()
    server.serve(URL, DATA)
    seen: list[int] = []
    fetch(server, tmp_path / "m.bin", progress=seen.append)
    assert (tmp_path / "m.bin").read_bytes() == DATA and seen[-1] == len(DATA)
    dl.verify_sha256(tmp_path / "m.bin", sha(DATA))
    with pytest.raises(dl.IntegrityError):
        dl.verify_sha256(tmp_path / "m.bin", sha(b"other"))


def test_a_part_file_resumes_with_a_range_request(tmp_path):
    server = FakeServer()
    server.serve(URL, DATA)
    (tmp_path / "m.bin").write_bytes(DATA[:4000])
    fetch(server, tmp_path / "m.bin")
    assert server.ranges(URL) == ["bytes=4000-"] and (tmp_path / "m.bin").read_bytes() == DATA


def test_a_cut_network_resumes_where_it_stopped(tmp_path, no_waiting):
    server = FakeServer()
    server.script(URL, Reply(200, DATA, {"Content-Length": str(len(DATA))}, cut_after=6000),
                  Reply(206, DATA[6000:], {"Content-Length": str(len(DATA) - 6000),
                                           "Content-Range": f"bytes 6000-{len(DATA) - 1}/{len(DATA)}"}))
    fetch(server, tmp_path / "m.bin")
    assert server.ranges(URL) == [None, "bytes=6000-"] and (tmp_path / "m.bin").read_bytes() == DATA
    assert no_waiting == [1]  # a drop after progress waits Orca's first delay, then resumes


def test_a_short_clean_response_asks_for_the_next_segment_at_once(tmp_path, no_waiting):
    server = FakeServer()
    server.script(URL, Reply(200, DATA[:6000], {"Content-Length": "6000"}),
                  Reply(206, DATA[6000:], {"Content-Length": str(len(DATA) - 6000),
                                           "Content-Range": f"bytes 6000-{len(DATA) - 1}/{len(DATA)}"}))
    fetch(server, tmp_path / "m.bin")
    assert server.ranges(URL) == [None, "bytes=6000-"] and no_waiting == []  # range-capping proxies: no stall


def test_a_206_from_the_wrong_offset_is_discarded_and_fetched_again(tmp_path):
    server = FakeServer()
    (tmp_path / "m.bin").write_bytes(DATA[:4000])
    server.script(URL, Reply(206, DATA[100:], {"Content-Range": f"bytes 100-{len(DATA) - 1}/{len(DATA)}"}),
                  Reply(200, DATA, {"Content-Length": str(len(DATA))}))
    fetch(server, tmp_path / "m.bin")
    assert server.ranges(URL) == ["bytes=4000-", None] and (tmp_path / "m.bin").read_bytes() == DATA


def test_a_200_to_a_range_request_overwrites_the_part(tmp_path):
    server = FakeServer()
    (tmp_path / "m.bin").write_bytes(b"x" * 4000)
    server.script(URL, Reply(200, DATA, {"Content-Length": str(len(DATA))}))
    fetch(server, tmp_path / "m.bin")
    assert (tmp_path / "m.bin").read_bytes() == DATA


def test_a_416_deletes_the_part_and_starts_over(tmp_path):
    server = FakeServer()
    (tmp_path / "m.bin").write_bytes(b"x" * 4000)
    server.script(URL, Reply(416), Reply(200, DATA, {"Content-Length": str(len(DATA))}))
    fetch(server, tmp_path / "m.bin")
    assert server.ranges(URL) == ["bytes=4000-", None] and (tmp_path / "m.bin").read_bytes() == DATA


def test_redirects_are_followed_over_https_only_and_at_most_five(tmp_path):
    cdn = "https://cdn.example/blob?sig=1"
    server = FakeServer()
    server.script(URL, Reply(302, headers={"Location": cdn}))
    server.serve(cdn, DATA)
    fetch(server, tmp_path / "a.bin")
    assert (tmp_path / "a.bin").read_bytes() == DATA

    plain = FakeServer()
    plain.script(URL, Reply(302, headers={"Location": "http://cdn.example/blob"}))
    with pytest.raises(dl.DownloadError, match="redirect must use HTTPS"):
        fetch(plain, tmp_path / "b.bin")

    loop = FakeServer()
    loop.script(URL, Reply(302, headers={"Location": URL}))
    with pytest.raises(dl.DownloadError, match="Too many redirects"):
        fetch(loop, tmp_path / "c.bin")
    assert len(loop.requests) == 6

    with pytest.raises(dl.DownloadError, match="must use HTTPS"):
        dl.download_file("http://huggingface.co/x", tmp_path / "d.bin", 1, opener=server, abort=dl.Abort())


def test_retryable_failures_retry_with_orcas_delays_and_stop_after_four_stalls(tmp_path, no_waiting):
    server = FakeServer()
    server.script(URL, Reply(503), Reply(200, DATA, {"Content-Length": str(len(DATA))}))
    fetch(server, tmp_path / "a.bin")
    assert (tmp_path / "a.bin").read_bytes() == DATA and no_waiting == [1]

    no_waiting.clear()
    stalled = FakeServer()
    stalled.script(URL, Reply(503))
    with pytest.raises(dl.DownloadError, match=r"interrupted at 0% \(0 of 10240 bytes\) after 4 attempts: HTTP 503"):
        fetch(stalled, tmp_path / "b.bin")
    assert no_waiting == [1, 2, 4] and len(stalled.requests) == dl.MAX_NO_PROGRESS_ATTEMPTS


def test_a_retry_after_of_zero_still_waits_between_attempts(tmp_path, no_waiting):
    """A busy server's "Retry-After: 0" ended the voice download in half a second, all four attempts spent."""
    server = FakeServer()
    server.script(URL, Reply(503, headers={"Retry-After": "0"}))
    with pytest.raises(dl.DownloadError, match="after 4 attempts: HTTP 503"):
        fetch(server, tmp_path / "a.bin")
    assert no_waiting == [1, 2, 4]


def test_a_404_is_not_retried_and_a_long_retry_after_is_said_plainly(tmp_path):
    server = FakeServer()
    server.script(URL, Reply(404))
    with pytest.raises(dl.DownloadError, match="HTTP 404"):
        fetch(server, tmp_path / "a.bin")
    assert len(server.requests) == 1

    busy = FakeServer()
    busy.script(URL, Reply(429, headers={"Retry-After": "600"}))
    with pytest.raises(dl.DownloadError, match="server requested retry after 600 seconds"):
        fetch(busy, tmp_path / "b.bin")


def test_a_response_longer_than_the_recipe_fails(tmp_path):
    server = FakeServer()
    server.serve(URL, DATA)
    with pytest.raises(dl.DownloadError, match="exceeded its expected size"):
        fetch(server, tmp_path / "a.bin", size=100)


def test_a_server_that_never_ends_is_stopped_at_the_files_size(tmp_path):
    """A wrong server once wrote 47 GB in a minute: nothing past the pinned size is written, and the part goes."""
    class Endless:
        status, headers, reads = 200, {}, 0

        def read(self, n):
            Endless.reads += 1
            return b"x" * 4096

        def close(self):
            pass
    with pytest.raises(dl.DownloadError, match="exceeded its expected size"):
        fetch(lambda url, headers: Endless(), tmp_path / "a.bin")
    assert Endless.reads == 3 and not (tmp_path / "a.bin").exists()


def test_cancel_stops_a_stalled_transfer_at_once_and_keeps_the_part(tmp_path):
    hold = threading.Event()
    server = FakeServer()
    (tmp_path / "m.bin").write_bytes(DATA[:4000])
    server.script(URL, Reply(206, DATA[4000:], {"Content-Range": f"bytes 4000-{len(DATA) - 1}/{len(DATA)}"}, hold=hold))
    abort = dl.Abort()
    errors: list[BaseException] = []

    def run():
        try:
            fetch(server, tmp_path / "m.bin", abort=abort)
        except BaseException as err:  # noqa: BLE001
            errors.append(err)

    thread = threading.Thread(target=run)
    thread.start()
    time.sleep(0.2)
    started = time.monotonic()
    abort.trigger()
    thread.join(3)
    assert not thread.is_alive() and time.monotonic() - started < 2
    assert isinstance(errors[0], dl.Aborted)
    assert (tmp_path / "m.bin").read_bytes() == DATA[:4000]  # kept: the next download resumes it


def test_headers_parse_as_orcas_do():
    assert dl.parse_content_range("bytes 10-19/100") == (10, 19, 100)
    assert dl.parse_content_range("bytes 10-19/*") == (10, 19, None)
    assert dl.parse_content_range("bytes 19-10/100") is None and dl.parse_content_range("bytes 0-99/99") is None
    assert dl.parse_retry_after_s("7") == 7 and dl.parse_retry_after_s("") is None
    assert dl.is_retryable(ConnectionResetError()) and dl.is_retryable(dl.DownloadError("HTTP 502", http_status=502))
    assert not dl.is_retryable(dl.DownloadError("HTTP 403", http_status=403)) and not dl.is_retryable(ValueError())
