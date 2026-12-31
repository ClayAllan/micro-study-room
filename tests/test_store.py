"""Offline regression checks. No GitHub account, credentials or network required."""
import base64
import concurrent.futures
import copy
import hashlib
import json
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

from study_store import CliStore, MemoryStore, Store

REPO = "demo/study"
BANK = [{"id": "Q", "options": ["A", "B"]}, {"id": "S"}]
DEVICE = str(uuid.uuid4())


def attempt():
    return dict(kind="attempt", id=str(uuid.uuid4()), at="2026-01-01T00:00:00.000Z",
                mode="self", answer=["一段简答"], qid="S", ticks=[True, False],
                ok=False, solo=False, help=False, skip=False, seconds=12, choice=None, passed=None)


def msg(*events, **extra):
    return dict(dict(device=DEVICE, revision=0, since=0, events=list(events)), **extra)


def shot():
    return {"round": dict(run=str(uuid.uuid4()), ids=["Q", "S"], i=1,
                          results=[{"solo": True}], orders={"Q": [1, 0], "S": []}),
            "draft": dict(v=["private draft"], start=123, help=False, ran=False)}


def blob(raw):
    return hashlib.sha1(b"blob %d\0" % len(raw) + raw, usedforsecurity=False).hexdigest()


class GitHub:
    def __init__(self):
        self.raw = None
        self.private = True
        self.reads = self.writes = self.conflicts = 0
        self.fail_after_write = False

    def request(self, method, path, body, accept):
        if method == "GET":
            if path == "":
                return 200, json.dumps(dict(private=self.private, default_branch="main",
                                            full_name=REPO)).encode()
            if path == "/contents/settings/device.sha256?ref=main":
                return 200, b"A" * 64 + b"\n"
            assert path == "/contents/progress/state.json?ref=main" and "raw" in accept
            self.reads += 1
            return (200, self.raw) if self.raw is not None else (404, b"")
        assert method == "PUT" and path == "/contents/progress/state.json"
        payload = json.loads(body)
        assert payload["branch"] == "main"
        if payload.get("sha") != (blob(self.raw) if self.raw is not None else None):
            self.conflicts += 1
            return 409, b""
        self.raw = base64.b64decode(payload["content"], validate=True)
        self.writes += 1
        if self.fail_after_write:
            self.fail_after_write = False
            raise OSError("example of sensitive diagnostic text")
        return 200, json.dumps({"content": {"sha": blob(self.raw)}}).encode()

    def store(self):
        obj = Store(REPO, "testing", BANK)
        obj._request = self.request
        return obj


class Tests(unittest.TestCase):
    def test_device_revision_and_no_draft_on_disk(self):
        remote = GitHub()
        store = remote.store()
        other = str(uuid.uuid4())
        snapshot = shot()
        store.sync(msg(revision=2, shot=snapshot))
        self.assertEqual(store.sync(msg(revision=1, shot=None))["accepted"], 2)
        incoming = store.sync(msg(device=other))
        self.assertEqual(incoming["others"][0]["draft"], snapshot["draft"])
        self.assertEqual(remote.writes, 0)
        self.assertEqual(remote.reads, 1)
        store.sync(msg(attempt(), revision=3, shot=snapshot))
        self.assertNotIn(b"private draft", remote.raw)
        store.sync(msg(revision=4, shot=None))
        self.assertFalse(store.sync(msg(device=other))["others"])
        self.assertEqual(remote.writes, 1)

    def test_stale_writers_retry_without_overwrite(self):
        remote = GitHub()
        a, b = remote.store(), remote.store()
        a.sync(msg())
        b.sync(msg())
        first, second = attempt(), attempt()
        a.sync(msg(first))
        self.assertEqual(len(b.sync(msg(second))["events"]), 2)
        a.sync(msg(second, first))
        self.assertEqual(remote.conflicts, 2)
        self.assertEqual(remote.writes, 2)
        self.assertEqual([row["id"] for row in a.export()], [first["id"], second["id"]])
        with self.assertRaises(ValueError):
            b.sync(msg(dict(first, answer=["altered"])))

    def test_commit_timeout_retry_is_idempotent(self):
        remote = GitHub()
        store = remote.store()
        row = attempt()
        remote.fail_after_write = True
        with self.assertRaises(RuntimeError) as error:
            store.sync(msg(row))
        self.assertNotIn("sensitive", str(error.exception))
        self.assertEqual(len(store.sync(msg(row))["events"]), 1)
        self.assertEqual(remote.writes, 1)

    def test_rejects_corrupt_or_public_storage(self):
        remote = GitHub()
        remote.private = False
        with self.assertRaises(RuntimeError):
            remote.store().sync(msg(attempt()))
        remote.private = True
        self.assertEqual(remote.store().pairing_digest(), "a"*64)
        remote.raw = b'{"events":[{"seq":3}]}'
        with self.assertRaises(RuntimeError):
            remote.store().sync(msg(attempt()))
        self.assertEqual(remote.writes, 0)

    def test_large_raw_history_and_pagination(self):
        remote = GitHub()
        rows = [dict(attempt(), seq=i+1, answer=["多字节"*32]) for i in range(3000)]
        remote.raw = json.dumps(dict(events=rows), ensure_ascii=False).encode()
        self.assertGreater(len(remote.raw), 1024**2)
        store = remote.store()
        page = store.sync(msg(attempt()))
        self.assertTrue(page["more"])
        self.assertEqual(len(page["events"]), 60)
        page = store.sync(msg(since=3000))
        self.assertFalse(page["more"])
        self.assertEqual([row["seq"] for row in page["events"]], [3001])

    def test_parallel_sessions_and_copy_isolation(self):
        store = MemoryStore(BANK)
        rows = [attempt() for _ in range(20)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            list(pool.map(store.sync, [msg(r) for r in rows+rows]))
        result = store.export()
        self.assertEqual(len(result), 20)
        result[0]["answer"][0] = "modified"
        self.assertNotEqual(result, store.export())
        fav = dict(kind="favorite", value=True, id=str(uuid.uuid4()), qid="Q", at=rows[0]["at"])
        self.assertEqual(store.sync(msg(fav, since=20))["events"][0]["value"], True)
        self.assertFalse(store.export(20))

    def test_swipe_round_preserves_gaps_and_completed_cards(self):
        store = MemoryStore(BANK)
        snap = shot()
        snap["round"].update(i=0, results=[None, dict(v=["done"], solo=True, ok=True)])
        snap["draft"] = dict(v=[], elapsed=2300)
        store.sync(msg(revision=1, shot=snap))
        other = store.sync(msg(device=str(uuid.uuid4())))
        self.assertEqual(other["others"][0]["round"], snap["round"])
        self.assertEqual(other["others"][0]["draft"], snap["draft"])
        self.assertEqual(other["events"], [])
        for bad in ([None, None, None], [None, {"v": []}],
                    [None, {"solo": True, "v": [], "pick": 0}], [False]):
            snap["round"]["results"] = bad
            with self.assertRaises(ValueError):
                store.sync(msg(revision=2, shot=snap))

    def test_input_validation_precedes_writes(self):
        store = MemoryStore(BANK)
        bad = shot()
        bad["round"]["orders"]["Q"] = [1, 1]
        for invalid in (msg(revision=False), msg(since=-1), msg(key="other"), msg(shot=bad),
                        msg(shot=dict(shot(), draft={"v": [], "unknown": None})),
                        msg(*[attempt()]*17), msg(dict(attempt(), at="invalid")),
                        msg(dict(attempt(), id="unknown")), msg(dict(attempt(), secret="value")),
                        msg(dict(attempt(), choice=0)), msg(dict(attempt(), qid="other")),
                        msg(dict(attempt(), solo=True)), msg(dict(attempt(), passed=9)),
                        msg(dict(attempt(), ticks=[None])), msg(dict(attempt(), answer=["X"*6001]))):
            with self.assertRaises(ValueError):
                store.sync(copy.deepcopy(invalid))
        self.assertEqual(store.export(), [])

    def test_cli_http_framing(self):
        cli = CliStore(REPO, BANK)
        for sep in [b"\n", b"\r\n"]:
            data = sep.join([b"HTTP/2.0 200 OK", b"Content-Type: application/json", b"", b"class\n"])
            with patch("study_store.subprocess.run", return_value=SimpleNamespace(stdout=data)) as run:
                self.assertEqual(cli._call("/contents/state"), (200, b"class\n"))
                self.assertIn("github.com", run.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
