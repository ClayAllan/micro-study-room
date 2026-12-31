"""Small, isolated trial for friends. The server never needs the pairing code.

Keep one instance per server process. Only account hashes, event UUIDs and
opaque browser-encrypted boxes are persisted. No fallback to the owner's log.
"""
import base64
from collections import deque
import hashlib
import json
import math
import re
import threading
import time

from study_store import Store, _encode, _num, _uuid


_BRANCH = "friends-v1"
_PATH = "/contents/peers.json"
_ACCOUNT_BYTES = 2 * 1024 * 1024
_TOTAL_BYTES = 16 * 1024 * 1024
_ERROR = "Friend storage unavailable"
_BOX = re.compile(r"[a-zA-Z0-9_-]{40,65536}")
_ACCESS = re.compile(r"[a-zA-Z0-9_-]{43}")


def _valid(row):
    return (type(row) is dict and row.keys() == {"id", "box"} and _uuid(row["id"])
            and type(row["box"]) is str and len(row["box"]) % 4 != 1
            and _BOX.fullmatch(row["box"]))


def _read(raw):
    try:
        state = json.loads(raw)
        if (type(state) is not dict or state.keys() != {"v", "accounts"}
                or type(state["v"]) is not int or state["v"] != 1):
            raise ValueError
        accounts = state["accounts"]
        if type(accounts) is not dict or len(accounts) > 12:
            raise ValueError
        for name, rows in accounts.items():
            if (not re.fullmatch(r"[0-9a-f]{64}", name) or type(rows) is not list
                    or not all(map(_valid, rows)) or len(_encode(rows)) > _ACCOUNT_BYTES
                    or len({r["id"] for r in rows}) != len(rows)):
                raise ValueError
        return accounts
    except (ValueError, TypeError, RecursionError):
        raise RuntimeError(_ERROR) from None


def _page(rows, offset):
    page = []
    size = 0
    for seq, row in enumerate(rows[offset:offset+60], offset+1):
        size += len(row["box"]) + 100
        if size > 199900:
            break
        page.append(dict(row, seq=seq))
    return {"events": page, "more": offset + len(page) < len(rows)}


def _batch(op, payload):
    if op in ("peer_pair", "peer_create") and (payload is None or payload == {}):
        return 0, []
    if type(payload) is dict:
        if op == "peer_export" and payload.keys() == {"after"} and _num(payload["after"]):
            return payload["after"], []
        if op == "peer_sync" and payload.keys() == {"since", "events"}:
            events = payload["events"]
            if (_num(payload["since"]) and type(events) is list and len(events) <= 16
                    and all(map(_valid, events)) and len(_encode(events)) <= 500000):
                return payload["since"], [r.copy() for r in events]
    raise ValueError("Invalid friend request")


class MemoryPeers:
    def __init__(self):
        self._accounts = {}
        self._lock = threading.RLock()

    def _refresh(self):
        pass

    def _save(self, raw):
        return True

    def _limit(self, name, create):
        return 0

    def handle(self, op, key, payload):
        if type(key) is not str or not _ACCESS.fullmatch(key):
            return {"denied": True}
        name = hashlib.sha256(key.encode("ascii")).hexdigest()
        offset, batch = _batch(op, payload)
        with self._lock:
            for _ in range(4):
                self._refresh()
                rows = self._accounts.get(name)
                create = op == "peer_create"
                if create:
                    if rows is not None:
                        return {"ok": True}
                    if len(self._accounts) >= 12:
                        return {"full": True}
                    updated = []
                elif rows is None:
                    return {"denied": True}
                elif op == "peer_pair":
                    return {"ok": True}
                elif offset > len(rows):
                    raise RuntimeError(_ERROR)
                elif not batch:
                    return _page(rows, offset)
                else:
                    # A retry may use a new random IV. Match UUIDs, not ciphertext.
                    known = {r["id"] for r in rows}
                    updated = rows.copy()
                    for event in batch:
                        if event["id"] not in known:
                            updated.append(event)
                            known.add(event["id"])
                    if len(updated) == len(rows):
                        return _page(rows, offset)
                    if len(_encode(updated)) > _ACCOUNT_BYTES:
                        return {"full": True}
                retry = self._limit(name, create)
                if retry:
                    return {"busy": True, "retry": retry}
                accounts = {**self._accounts, name: updated}
                raw = _encode({"v": 1, "accounts": accounts}) + b"\n"
                if len(raw) > _TOTAL_BYTES:
                    return {"full": True}
                if self._save(raw):
                    self._accounts = accounts
                    return {"ok": True} if create else _page(updated, offset)
            return {"busy": True, "retry": 12}


class PeerStore(MemoryPeers):
    def __init__(self, repo, token):
        super().__init__()
        self._api = Store(repo, token, [])
        self._sha = None
        self._expires = self._blocked_until = 0
        self._writes = deque()

    def _limit(self, name, create):
        # Charge each network write, including stale-SHA retries and failed writes.
        now = time.monotonic()
        while self._writes and now - self._writes[0][0] >= 3600:
            self._writes.popleft()
        all_times = [t for t, _, _ in self._writes]
        mine = [t for t, n, _ in self._writes if n == name]
        rules = [(all_times, 25, 60), (all_times, 220, 3600),
                 (mine, 10, 60), (mine, 100, 3600)]
        if create:
            rules.append(([t for t, _, c in self._writes if c], 4, 60))
        wait = max((times[-count] + seconds - now for times, count, seconds in rules
                    if len(times) >= count), default=0)
        if wait > 0:
            return math.ceil(wait)
        self._writes.append((now, name, create))
        return 0

    def _refresh(self):
        now = time.monotonic()
        if now < self._blocked_until:
            raise RuntimeError(_ERROR)
        if now < self._expires:
            return
        self._blocked_until = now+15
        self._api._private()
        status, raw = self._api._call(_PATH + "?ref=" + _BRANCH, raw=True)
        if status != 200 or not raw or len(raw) > _TOTAL_BYTES:
            raise RuntimeError(_ERROR)
        # Git blob identity from exactly the bytes read. Never perform a create-only PUT.
        sha = hashlib.sha1(b"blob %d\0" % len(raw) + raw, usedforsecurity=False).hexdigest()
        if sha != self._sha:
            accounts = _read(raw)
            if any(accounts.get(name, [])[:len(rows)] != rows or name not in accounts
                   for name, rows in self._accounts.items()):
                raise RuntimeError(_ERROR)
            self._accounts, self._sha = accounts, sha
        self._blocked_until = 0
        self._expires = time.monotonic()+15

    def _save(self, raw):
        if not self._sha:
            raise RuntimeError(_ERROR)
        self._expires = 0
        # Recheck privacy before each write, even if a previous read was cached.
        self._api._private_until = 0
        self._api._private()
        body = _encode({"branch": _BRANCH, "message": "Sync encrypted practice",
                        "sha": self._sha, "content": base64.b64encode(raw).decode("ascii")})
        status, data = self._api._call(_PATH, body=body)
        if status == 409:
            return False
        try:
            sha = json.loads(data)["content"]["sha"]
            if status == 200 and re.fullmatch(r"[a-f0-9]{40}", sha):
                self._sha = sha
                self._expires = time.monotonic()+15
                return True
        except (KeyError, TypeError, ValueError, RecursionError):
            pass
        raise RuntimeError(_ERROR)
