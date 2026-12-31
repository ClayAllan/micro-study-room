"""One private study log per store. Only call it after authenticating the device.

Keep one instance per account via st.cache_resource. Drafts stay in process
memory; only submissions and favorite changes are committed to GitHub.
"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import re
import subprocess
import threading
import time
from datetime import datetime
from http.client import HTTPSConnection


_EVENTS = "/contents/progress/state.json"
_DIGEST = "/contents/settings/device.sha256"
_RAW = "application/vnd.github.raw+json"
_JSON = "application/vnd.github+json"
_UUID = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")
_MAX_FILE = 32 * 1024 * 1024
_UNAVAILABLE = "Private study storage unavailable"


def _require(condition):
    if not condition:
        raise ValueError("Invalid study data")


def _fields(obj, required, optional=()):
    _require(type(obj) is dict and set(required) <= obj.keys() <= set(required) | set(optional))


def _encode(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def _num(n):
    return type(n) is int and 0 <= n <= 2**53 - 1


def _uuid(s):
    return type(s) is str and _UUID.fullmatch(s)


def _answers(xs):
    _require(type(xs) is list and len(xs) <= 4 and
             all(type(v) is str and len(v) <= 6000 for v in xs))


def _ticks(xs):
    _require(type(xs) is list and len(xs) <= 4 and all(type(v) is bool for v in xs))


def _event(e, options):
    core = ("id", "kind", "qid", "at")
    attempt = ("choice", "answer", "ticks", "ok", "solo", "help", "skip", "seconds", "mode", "passed")
    _require(type(e) is dict and e.get("kind") in ("attempt", "favorite"))
    _fields(e, core + (("value",) if e["kind"] == "favorite" else attempt))
    _require(_uuid(e["id"]) and type(e["qid"]) is str and e["qid"] in options)
    _require(type(e["at"]) is str and len(e["at"]) <= 32)
    try:
        stamp = datetime.fromisoformat(e["at"].replace("Z", "+00:00"))
        _require(stamp.tzinfo is not None and 2000 <= stamp.year <= 2200)
    except ValueError:
        raise ValueError("Invalid study timestamp") from None
    if e["kind"] == "favorite":
        _require(type(e["value"]) is bool)
        return
    _require(e["mode"] in ("auto", "self", "code", "reveal"))
    _require(all(type(e[k]) is bool for k in ("ok", "solo", "skip", "help")))
    _require(not e["solo"] or (e["ok"] and not e["skip"] and not e["help"]))
    _require(_num(e["seconds"]))
    _require(e["choice"] is None or (_num(e["choice"]) and e["choice"] < options[e["qid"]]))
    _require(e["passed"] is None or (_num(e["passed"]) and e["passed"] <= 8))
    _answers(e["answer"])
    _ticks(e["ticks"])


def _work(item, count, completed):
    flags = ("ran", "viewOld", "open", "help", "skip")
    if completed:
        flags += ("solo", "ok", "omitted")
    _fields(item, ("v",), flags + ("start", "elapsed", "pick", "ticks"))
    _answers(item["v"])
    _require(all(type(item[k]) is bool for k in flags if k in item))
    _require(not completed or "solo" in item)
    _require("start" not in item or _num(item["start"]))
    _require("elapsed" not in item or _num(item["elapsed"]))
    _require("pick" not in item or (_num(item["pick"]) and item["pick"] < count))
    _ticks(item.get("ticks", []))


def _snapshot(shot, options):
    _fields(shot, ("round", "draft"))
    a = shot["round"]
    _fields(a, ("run", "ids", "i", "results", "orders"))
    ids, i = a["ids"], a["i"]
    _require(_uuid(a["run"]) and type(ids) is list and 1 <= len(ids) <= 30)
    _require(all(type(k) is str and k in options for k in ids) and _num(i) and i < len(ids))
    _require(type(a["orders"]) is dict and a["orders"].keys() <= set(ids))
    for k, order in a["orders"].items():
        _require(type(order) is list and len(order) == options[k] and all(map(_num, order)))
        _require(sorted(order) == list(range(options[k])))
    results = a["results"]
    _require(type(results) is list and len(results) <= len(ids))
    for index, result in enumerate(results):
        if result is None:
            continue  # A skipped card is neither a mistake nor a submission.
        if type(result) is dict and result.keys() == {"solo"}:
            _require(type(result["solo"]) is bool)  # Legacy compact snapshot.
        else:
            _work(result, options[ids[index]], True)
    if shot["draft"] is not None:
        _work(shot["draft"], options[ids[i]], False)
    _require(len(_encode(shot)) <= 60000)


class MemoryStore:
    def __init__(self, bank):
        self._options = {q["id"]: len(q.get("options") or []) for q in bank}
        self._sessions = {}
        self._events = []
        self._lock = threading.RLock()

    def _refresh(self):
        pass

    def _save(self, events):
        self._events = events
        return True

    def _merge(self, incoming, since):
        for _ in range(4):
            self._refresh()
            if since > len(self._events):
                raise RuntimeError("Study history is behind this device")
            if not incoming:
                return
            events = self._events.copy()
            known = {e["id"]: e for e in events}
            for e in incoming:
                old = known.get(e["id"])
                if old:
                    _require(old == dict(e, seq=old["seq"]))
                else:
                    row = dict(e, seq=len(events)+1)
                    events.append(row)
                    known[e["id"]] = row
            if len(events) == len(self._events) or self._save(events):
                return
        raise RuntimeError("Concurrent changes, try again")

    def sync(self, msg):
        _fields(msg, ("device", "revision", "since", "events"), ("shot",))
        device, rev, since = msg["device"], msg["revision"], msg["since"]
        _require(_uuid(device) and _num(rev) and _num(since))
        _require(type(msg["events"]) is list and len(msg["events"]) <= 16)
        try:
            _require(len(_encode(msg)) <= 500000)
        except (TypeError, ValueError, RecursionError):
            raise ValueError("Invalid study data") from None
        for event in msg["events"]:
            _event(event, self._options)
        if msg.get("shot") is not None:
            _snapshot(msg["shot"], self._options)
        with self._lock:
            self._merge(copy.deepcopy(msg["events"]), since)
            now = int(time.time() * 1000)
            self._sessions = {k: v for k, v in self._sessions.items()
                              if now - v["stamp"] < 86400000}
            previous = self._sessions.get(device)
            if "shot" in msg and (previous is None or previous["revision"] < rev):
                self._sessions[device] = dict(revision=rev, stamp=now, shot=copy.deepcopy(msg["shot"]))
            others = [dict(s["shot"], time=s["stamp"]) for k, s in self._sessions.items()
                      if k != device and s["shot"] is not None]
            others.sort(key=lambda s: s["time"], reverse=True)
            return copy.deepcopy(dict(events=self._events[since:since+60],
                                      more=len(self._events) > since+60, others=others[:3],
                                      accepted=self._sessions.get(device, {}).get("revision")))

    def export(self, after=0):
        _require(_num(after))
        with self._lock:
            self._refresh()
            return copy.deepcopy([e for e in self._events[after:] if e["kind"] == "attempt"][:60])


class Store(MemoryStore):
    """Server-only, fine-grained token with Contents read/write on one private repo."""

    def __init__(self, repo, token, bank):
        super().__init__(bank)
        _require(type(repo) is str and re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9._-]*", repo))
        _require(type(token) is str and re.fullmatch(r"[A-Za-z0-9_.=-]{1,1024}", token))
        self._base = "/repos/" + repo
        self._token = token
        self._sha = None
        self._expires = self._private_until = 0

    def _request(self, method, path, body, accept):
        conn = HTTPSConnection("api.github.com", timeout=12)
        try:
            headers = {"User-Agent": "MicroStudyRoom/1.0", "Accept": accept,
                       "Authorization": "Bearer " + self._token, "Content-Type": "application/json"}
            conn.request(method, self._base + path, body=body, headers=headers)
            resp = conn.getresponse()
            return resp.status, resp.read(_MAX_FILE+1)
        finally:
            conn.close()

    def _call(self, path, *, body=None, raw=False):
        try:
            status, data = self._request("GET" if body is None else "PUT", path, body,
                                         _RAW if raw else _JSON)
            if len(data) <= _MAX_FILE:
                return status, data
        except Exception:
            pass
        raise RuntimeError(_UNAVAILABLE)

    def _private(self):
        if time.monotonic() >= self._private_until:
            status, data = self._call("")
            try:
                meta = json.loads(data)
                valid = (status == 200 and meta["private"] is True and
                         meta["default_branch"] == "main" and
                         "/repos/" + meta["full_name"].lower() == self._base.lower())
            except (ValueError, TypeError, KeyError, AttributeError):
                valid = False
            if not valid:
                raise RuntimeError(_UNAVAILABLE)
            self._private_until = time.monotonic()+60

    def pairing_digest(self):
        with self._lock:
            self._private()
            status, data = self._call(_DIGEST + "?ref=main", raw=True)
            if status != 200 or not re.fullmatch(rb"[a-fA-F0-9]{64}", data.strip()):
                raise RuntimeError(_UNAVAILABLE)
            return data.strip().decode("ascii").lower()

    def _refresh(self):
        if time.monotonic() < self._expires:
            return
        self._private()
        status, raw = self._call(_EVENTS + "?ref=main", raw=True)
        if status == 404 and not self._sha:
            self._events = []
        elif status == 200:
            # The git blob ID is taken from the exact bytes read, including newlines.
            sha = hashlib.sha1(b"blob %d\0" % len(raw) + raw, usedforsecurity=False).hexdigest()
            if sha != self._sha:
                try:
                    data = json.loads(raw)
                    _fields(data, ("events",), ("sessions",))
                    events = data["events"]
                    _require(type(events) is list and not data.get("sessions"))
                    _require(events[:len(self._events)] == self._events)
                    ids = set()
                    for n, e in enumerate(events, 1):
                        _require(type(e) is dict and _num(e.get("seq")) and e["seq"] == n)
                        _event({k: v for k, v in e.items() if k != "seq"}, self._options)
                        _require(e["id"] not in ids)
                        ids.add(e["id"])
                except (KeyError, ValueError, TypeError, RecursionError):
                    raise RuntimeError("Invalid private study log") from None
                self._events, self._sha = events, sha
        else:
            raise RuntimeError(_UNAVAILABLE)
        self._expires = time.monotonic()+12

    def _save(self, events):
        self._private()
        raw = _encode({"events": events, "sessions": {}}) + b"\n"
        if len(raw) > _MAX_FILE:
            raise RuntimeError("Study archive is full")
        body = dict(message="Sync study progress", branch="main",
                    content=base64.b64encode(raw).decode("ascii"))
        if self._sha:
            body["sha"] = self._sha
        self._expires = 0
        status, data = self._call(_EVENTS, body=_encode(body))
        if status in (409, 422):
            return False
        try:
            sha = json.loads(data)["content"]["sha"]
            if status in (200, 201) and re.fullmatch(r"[a-f0-9]{40}", sha):
                self._events, self._sha, self._expires = events, sha, time.monotonic()+12
                return True
        except (KeyError, TypeError, ValueError):
            pass
        raise RuntimeError(_UNAVAILABLE)


class CliStore(Store):
    """Desktop-only adapter. The logged-in GitHub CLI owns its credentials."""

    def __init__(self, repo, bank):
        super().__init__(repo, "cli", bank)

    def _request(self, method, path, body, accept):
        cmd = ["gh", "api", "--hostname", "github.com", "--include", "--method", method,
               "-H", "Accept: " + accept, self._base + path]
        if body is not None:
            cmd.extend(["--input", "-"])
        proc = subprocess.run(cmd, input=body, capture_output=True, timeout=20,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        response = re.match(rb"HTTP/[0-9.]+ (\d{3})[^\n]*\n.*?\r?\n\r?\n",
                            proc.stdout, re.DOTALL)
        if not response:
            raise RuntimeError(_UNAVAILABLE)
        return int(response.group(1)), proc.stdout[response.end():]
