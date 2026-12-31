"""Offline peer protocol and simulated GitHub CAS tests, with synthetic data only."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import unittest
import uuid
from unittest.mock import patch

import peer_store
from peer_store import MemoryPeers, PeerStore


REPO = "school/records"
KEY = "A" * 43
SECOND = "B" * 43


def account(key):
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def row(length=64):
    return {"id": str(uuid.uuid4()), "box": "a" * length}


def sync(store, key, *rows, since=0):
    return store.handle("peer_sync", key, {"since": since, "events": list(rows)})


def create(store, key=KEY):
    return store.handle("peer_create", key, {})


def export(store, key=KEY, after=0):
    return store.handle("peer_export", key, {"after": after})


def blob(raw):
    return hashlib.sha1(b"blob %d\0" % len(raw) + raw, usedforsecurity=False).hexdigest()


class Remote:
    def __init__(self):
        self.raw = b'{"v":1,"accounts":{}}\n'
        self.private = True
        self.reads = self.writes = self.conflicts = 0
        self.fail_after_write = False

    def request(self, method, path, body, accept):
        if method == "GET":
            if path == "":
                return 200, json.dumps(dict(private=self.private, full_name=REPO,
                                            default_branch="main")).encode()
            assert path == "/contents/peers.json?ref=friends-v1" and "raw" in accept
            self.reads += 1
            if self.raw is None:
                return 404, b""
            return 200, self.raw
        assert method == "PUT" and path == "/contents/peers.json"
        payload = json.loads(body)
        assert payload["branch"] == "friends-v1" and payload["sha"]
        if self.raw is None:
            return 404, b""
        if payload["sha"] != blob(self.raw):
            self.conflicts += 1
            return 409, b""
        self.raw = base64.b64decode(payload["content"], validate=True)
        self.writes += 1
        if self.fail_after_write:
            self.fail_after_write = False
            raise OSError("sensitive diagnostic")
        return 200, json.dumps({"content": {"sha": blob(self.raw)}}).encode()

    def store(self):
        store = PeerStore(REPO, "test", )
        store._api._request = self.request
        return store


class PeerTests(unittest.TestCase):
    def test_pairs_capacity_and_isolation(self):
        store = MemoryPeers()
        for op, payload in (("peer_pair", {}), ("peer_sync", {"since": 0, "events": []}),
                            ("peer_export", {"after": 0})):
            self.assertEqual(store.handle(op, KEY, payload), {"denied": True})
        for letter in "ABCDEFGHIJKL":
            self.assertEqual(create(store, letter * 43), {"ok": True})
        self.assertEqual(create(store), {"ok": True})
        self.assertEqual(create(store, "M"*43), {"full": True})
        self.assertEqual(store.handle("peer_pair", KEY, {}), {"ok": True})
        event = row()
        result = sync(store, KEY, event)
        self.assertEqual(result, {"events": [dict(event, seq=1)], "more": False})
        self.assertEqual(export(store, SECOND), {"events": [], "more": False})
        result["events"][0]["box"] = "overwritten"
        self.assertEqual(export(store)["events"][0]["box"], event["box"])
        self.assertEqual(sync(store, SECOND, event)["events"][0]["seq"], 1)

    def test_new_nonce_on_retry_and_unknown_response(self):
        remote = Remote()
        store = remote.store()
        create(store)
        first = row()
        remote.fail_after_write = True
        with self.assertRaises(RuntimeError) as err:
            sync(store, KEY, first)
        self.assertNotIn("sensitive", str(err.exception))
        retry = dict(first, box="b"*44)
        self.assertEqual(sync(store, KEY, retry, retry)["events"], [dict(first, seq=1)])
        self.assertEqual(remote.writes, 2)
        self.assertNotIn(KEY.encode(), remote.raw)
        self.assertEqual(json.loads(remote.raw), {"v": 1, "accounts": {account(KEY): [first]}})

    def test_two_processes_resolve_cas(self):
        remote = Remote()
        a, b = remote.store(), remote.store()
        create(a)
        create(b, SECOND)
        e1, e2, e3 = row(), row(), row()
        sync(a, KEY, e1)
        sync(b, KEY, e2)
        sync(a, SECOND, e3)
        self.assertEqual(remote.conflicts, 3)
        self.assertEqual(export(remote.store())["events"], [dict(e1, seq=1), dict(e2, seq=2)])
        self.assertEqual(export(remote.store(), SECOND)["events"], [dict(e3, seq=1)])

    def test_threaded_idempotence(self):
        store = MemoryPeers()
        create(store)
        rows = [row() for _ in range(70)]
        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda r: sync(store, KEY, r), rows+rows))
        first = export(store)
        second = export(store, after=60)
        self.assertEqual(len(first["events"]), 60)
        self.assertTrue(first["more"])
        self.assertFalse(second["more"])
        self.assertEqual([r["seq"] for r in first["events"]+second["events"]], list(range(1, 71)))

    def test_multi_megabyte_pagination_and_account_quota(self):
        remote = Remote()
        rows = [row(65536) for _ in range(31)]
        remote.raw = json.dumps({"v": 1, "accounts": {account(KEY): rows}}).encode()
        self.assertGreater(len(remote.raw), 1024*1024)
        store = remote.store()
        after = 0
        while True:
            page = export(store, after=after)
            self.assertLess(len(json.dumps(page)), 200000)
            for event in page["events"]:
                after += 1
                self.assertEqual(event, dict(rows[after-1], seq=after))
            if not page["more"]:
                break
        self.assertEqual(after, 31)
        self.assertEqual(sync(store, KEY, row(65536)), {"full": True})
        self.assertEqual(remote.writes, 0)
        sync(store, KEY, row(), since=31)
        self.assertEqual(remote.writes, 1)
        self.assertEqual(remote.reads, 1)
        with patch.object(peer_store, "_TOTAL_BYTES", len(remote.raw)+20):
            self.assertEqual(create(store, SECOND), {"full": True})
        self.assertEqual(remote.writes, 1)

    def test_no_creation_on_missing_or_corrupt_branch(self):
        for raw in (None, b"not json", b'{"v":true,"accounts":{}}', b'{"v":1,"accounts":{"bad":[]}}',
                    b'{"v":1,"accounts":{},"extra":{}}'):
            remote = Remote()
            remote.raw = raw
            store = remote.store()
            for _ in range(2):
                with self.assertRaises(RuntimeError):
                    create(store)
            self.assertEqual(remote.writes, 0)
            self.assertEqual(remote.reads, 1)
        remote = Remote()
        remote.private = False
        with self.assertRaises(RuntimeError):
            create(remote.store())
        self.assertEqual(remote.reads, 0)
        remote.private = True
        store = remote.store()
        create(store)
        remote.private = False
        with self.assertRaises(RuntimeError):
            sync(store, KEY, row())
        self.assertEqual(remote.writes, 1)

    def test_validate_before_remote_access(self):
        remote = Remote()
        store = remote.store()
        for key in ("", "A"*42, "A"*44, "A"*42+"=", "A"*42+"+", 1, None, []):
            self.assertEqual(create(store, key), {"denied": True})
        for invalid in (None, {}, dict(row(), seq=7), dict(row(), id="no"),
                        row(39), row(41), row(65537), dict(row(), box="+" * 40),
                        dict(row(), box="B"*43+"="), dict(row(), answer="do not persist")):
            with self.assertRaises(ValueError):
                sync(store, KEY, invalid)
        for bad in (-1, True, 1.5, "1", None):
            with self.assertRaises(ValueError):
                export(store, after=bad)
        with self.assertRaises(ValueError):
            sync(store, KEY, *[row() for _ in range(17)])
        with self.assertRaises(ValueError):
            sync(store, KEY, *[row(65536) for _ in range(8)])
        self.assertEqual(remote.reads + remote.writes, 0)

    def test_read_cache_and_noop_writes(self):
        remote = Remote()
        store = remote.store()
        with patch("peer_store.time.monotonic", return_value=100) as clock:
            create(store)
            for _ in range(20):
                create(store)
                export(store)
                sync(store, KEY)
            clock.return_value = 114
            export(store)
            self.assertEqual(remote.reads, 1)
            clock.return_value = 115
            export(store)
            self.assertEqual(remote.reads, 2)
            self.assertEqual(remote.writes, 1)
            remote.raw = b'{"v":1,"accounts":{}}'
            clock.return_value = 131
            with self.assertRaises(RuntimeError):
                create(store)

    def test_write_rate_limit_and_recovery(self):
        remote = Remote()
        store = remote.store()
        with patch("peer_store.time.monotonic", return_value=100) as clock:
            for c in "ABCD":
                self.assertEqual(create(store, c*43), {"ok": True})
            self.assertEqual(create(store, "E"*43), {"busy": True, "retry": 60})
            for _ in range(9):
                sync(store, KEY, row())
            self.assertEqual(sync(store, KEY, row()), {"busy": True, "retry": 60})
            self.assertEqual(remote.writes, 13)
            self.assertEqual(len(export(store)["events"]), 9)
            clock.return_value += 61
            self.assertEqual(len(sync(store, KEY, row())["events"]), 10)
            self.assertEqual(create(store, "E"*43), {"ok": True})


if __name__ == "__main__":
    unittest.main()
