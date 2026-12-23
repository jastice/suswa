#!/usr/bin/env python3
"""In-memory fake of the Phase 4G Worker (docs/CONTRACT-4G.md).

Standard library only. It serves /health, /mem, /chat and /jobs as the contract
describes (bearer auth, SHA-1 checks, framing, 409 and 422 on compare-and-set),
and test-only routes under /_test/ that need no auth:

  GET  /_test/count?prefix=/mem    {"count": N}  requests so far whose path starts with prefix
                                   (the /_test/ routes themselves are not counted)
  GET  /_test/requests             {"requests": ["GET /mem/ref", ...]}  every request, in order
  POST /_test/telegram_failures    {"count": N}: the next N closes that carry a reply get a 502
                                   (the turn stays open), as when Telegram refuses the reply
  POST /_test/fail_jobs            {"keys": [..]}: marks jobs as failed; posting them again re-queues
  POST /_test/reset                clears the request log (not the stores)
  POST /_test/turn                 {"chat": N, "messages": [InMessage, ...]}: adds the messages to
                                   the chat's inbox and, if no turn is open, opens one with the
                                   whole inbox, as the Durable Object does. -> {"turnId": ".."|null,
                                   "opened": bool}
  GET  /_test/replies              {"replies": [{"chat","turnId","text","parts":[..]}, ...]}
                                   what would have been sent to Telegram (4096-char parts)
  GET  /_test/chat/<chatId>        {"inbox": [...], "turn": {...}|null, "view": "..", "head": ".."}

Every request body over 1 MB gets 413; ref names over 1000 characters, 400.
Jobs finish immediately with the text "summary:<first 40 characters of the prompt>".
The model allowlist is the SUMMARY_MODELS environment variable (comma separated),
default "@cf/meta/llama-3.1-8b-instruct".

Usage: fake_worker.py [--port 0] [--token fake-token] [--exit-on-stdin-eof]
The first line on stdout is the port it listens on.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 1024 * 1024  # every request body, as in the contract
HEX40 = re.compile(r"^[0-9a-f]{40}$")
ABSENT = 0xFFFFFFFF


class State:
    def __init__(self, token):
        self.lock = threading.RLock()
        self.token = token
        self.objects = {}  # id -> bytes
        self.refs = {}  # name -> id
        self.jobs = {}  # key -> text
        self.chats = {}  # chatId(int) -> dict
        self.replies = []
        self.log = []  # "METHOD path"
        self.next_turn = 1
        self.failed_jobs = set()
        self.telegram_failures = 0  # next N closes with a reply get a 502
        self.models = [
            m.strip()
            for m in os.environ.get(
                "SUMMARY_MODELS", "@cf/meta/llama-3.1-8b-instruct"
            ).split(",")
            if m.strip()
        ]

    def chat(self, cid):
        return self.chats.setdefault(
            cid, {"inbox": [], "turn": None, "view": "", "head": None}
        )


class Reject(Exception):
    def __init__(self, status, body=None, raw=None, ctype="application/json"):
        self.status, self.body, self.raw, self.ctype = status, body, raw, ctype


def valid_ref(name):
    return (
        len(name) <= 1000
        and name.startswith("refs/")
        and ".." not in name
        and " " not in name
        and not any(ord(c) < 32 or ord(c) == 127 for c in name)
    )


def split_frames(data):
    """Parse framed records, or raise ValueError."""
    out, i, n = [], 0, len(data)
    while i < n:
        if i + 4 > n:
            raise ValueError("truncated length prefix")
        ln = int.from_bytes(data[i : i + 4], "big")
        i += 4
        if ln == ABSENT:
            raise ValueError("absent record in an upload")
        if i + ln > n:
            raise ValueError("record longer than the body")
        out.append(data[i : i + ln])
        i += ln
    return out


def make_handler(state):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        # -- plumbing ---------------------------------------------------
        def send(self, status, body=None, raw=None, ctype="application/json"):
            data = raw if raw is not None else json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def read_body(self):
            ln = int(self.headers.get("Content-Length") or 0)
            return self.rfile.read(ln) if ln else b""

        def read_json(self, body):
            try:
                v = json.loads(body.decode("utf-8"))
            except Exception:
                raise Reject(400, {"error": "bad json"})
            if not isinstance(v, dict):
                raise Reject(400, {"error": "expected a json object"})
            return v

        def handle_any(self, method):
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
            body = self.read_body()
            try:
                if len(body) > MAX_BODY and not path.startswith("/_test/"):
                    with state.lock:
                        state.log.append(method + " " + path)
                    raise Reject(413, {"error": "body too large"})
                if path.startswith("/_test/"):
                    return self.test_route(method, path, query, body)
                with state.lock:
                    state.log.append(method + " " + path)
                if path == "/health":
                    return self.send(200, {"ok": True})
                if path == "/telegram":
                    # Not faked: the test routes stand in for Telegram.
                    raise Reject(404, {"error": "not faked"})
                auth = self.headers.get("Authorization", "")
                if auth != "Bearer " + state.token:
                    raise Reject(401, {"error": "unauthorized"})
                if path.startswith("/mem/"):
                    return self.mem(method, path, query, body)
                if path.startswith("/chat/"):
                    return self.chat(method, path, body)
                if path.startswith("/jobs"):
                    return self.jobs(method, path, body)
                raise Reject(404, {"error": "no such route"})
            except Reject as r:
                self.send(r.status, r.body, r.raw, r.ctype)
            except Exception as e:  # a bug in the fake: make it visible
                self.send(500, {"error": repr(e)})

        def do_GET(self):
            self.handle_any("GET")

        def do_POST(self):
            self.handle_any("POST")

        def do_PUT(self):
            self.handle_any("PUT")

        def do_DELETE(self):
            self.handle_any("DELETE")

        # -- /mem ---------------------------------------------------------
        def mem(self, method, path, query, body):
            if path.startswith("/mem/object/"):
                oid = urllib.parse.unquote(path[len("/mem/object/"):])
                if not HEX40.match(oid):
                    raise Reject(400, {"error": "bad object id"})
                if method == "GET":
                    with state.lock:
                        data = state.objects.get(oid)
                    if data is None:
                        raise Reject(404, {"error": "not found"})
                    return self.send(200, raw=data, ctype="application/octet-stream")
                if method == "PUT":
                    if hashlib.sha1(body).hexdigest() != oid:
                        raise Reject(400, {"error": "sha1 mismatch"})
                    with state.lock:
                        state.objects[oid] = body
                    return self.send(200, {"id": oid})
                raise Reject(405, {"error": "method not allowed"})
            if path == "/mem/objects" and method == "POST":
                try:
                    recs = split_frames(body)
                except ValueError as e:
                    raise Reject(400, {"error": "bad framing: " + str(e)})
                ids = [hashlib.sha1(r).hexdigest() for r in recs]
                with state.lock:
                    for i, r in zip(ids, recs):
                        state.objects[i] = r
                return self.send(200, {"ids": ids})
            if path == "/mem/objects/get" and method == "POST":
                ids = self.read_json(body).get("ids")
                if (
                    not isinstance(ids, list)
                    or len(ids) > 256
                    or not all(isinstance(i, str) and HEX40.match(i) for i in ids)
                ):
                    raise Reject(400, {"error": "ids must be at most 256 object ids"})
                out = bytearray()
                with state.lock:
                    for i in ids:
                        d = state.objects.get(i)
                        if d is None:
                            out += ABSENT.to_bytes(4, "big")
                        else:
                            out += len(d).to_bytes(4, "big") + d
                return self.send(200, raw=bytes(out), ctype="application/octet-stream")
            if path == "/mem/ref" and method == "GET":
                name = (query.get("name") or [""])[0]
                if not valid_ref(name):
                    raise Reject(400, {"error": "bad ref name"})
                with state.lock:
                    v = state.refs.get(name)
                if v is None:
                    raise Reject(404, {"error": "not found"})
                return self.send(200, {"id": v})
            if path == "/mem/cas" and method == "POST":
                req = self.read_json(body)
                name, expected, new = req.get("name"), req.get("expected"), req.get("new")
                if not isinstance(name, str) or not valid_ref(name):
                    raise Reject(400, {"error": "bad ref name"})
                if not (expected is None or (isinstance(expected, str) and HEX40.match(expected))):
                    raise Reject(400, {"error": "bad expected"})
                if not (isinstance(new, str) and HEX40.match(new)):
                    raise Reject(400, {"error": "bad new"})
                with state.lock:
                    if new not in state.objects:
                        raise Reject(422, {"ok": False, "missing": new})
                    cur = state.refs.get(name)
                    if cur != expected:
                        raise Reject(409, {"ok": False, "current": cur})
                    state.refs[name] = new
                return self.send(200, {"ok": True})
            if path == "/mem/refs" and method == "GET":
                prefix = (query.get("prefix") or [""])[0]
                with state.lock:
                    refs = {k: v for k, v in sorted(state.refs.items()) if k.startswith(prefix)}
                return self.send(200, {"refs": refs})
            raise Reject(404, {"error": "no such route"})

        # -- /chat --------------------------------------------------------
        def open_turn(self, cid, chat):
            """Open a turn with the whole inbox, if none is open and the inbox is not empty."""
            if chat["turn"] is None and chat["inbox"]:
                tid = "turn-%d" % state.next_turn
                state.next_turn += 1
                chat["turn"] = {"turnId": tid, "messages": list(chat["inbox"])}
                return tid
            return None

        def chat(self, method, path, body):
            parts = path.split("/")  # ["", "chat", id, "turn"|"turns", ...]
            try:
                cid = int(parts[2])
            except (IndexError, ValueError):
                raise Reject(400, {"error": "bad chat id"})
            if len(parts) == 4 and parts[3] == "turn" and method == "GET":
                with state.lock:
                    t = state.chat(cid)["turn"]
                if t is None:
                    raise Reject(404, {"error": "no open turn"})
                return self.send(200, t)
            if (
                len(parts) == 6
                and parts[3] == "turns"
                and parts[5] == "close"
                and method == "POST"
            ):
                tid = urllib.parse.unquote(parts[4])
                req = self.read_json(body)
                reply, view, head = req.get("reply"), req.get("view"), req.get("head")
                if not (reply is None or isinstance(reply, str)) or not isinstance(view, str):
                    raise Reject(400, {"error": "bad close body"})
                if not (isinstance(head, str) and HEX40.match(head)):
                    raise Reject(400, {"error": "bad head"})
                with state.lock:
                    chat = state.chat(cid)
                    turn = chat["turn"]
                    if turn is None or turn["turnId"] != tid:
                        return self.send(200, {"closed": False})
                    if reply is not None and state.telegram_failures > 0:
                        state.telegram_failures -= 1
                        raise Reject(502, {"closed": False, "error": "telegram refused the reply"})
                    if reply is not None:
                        pieces = [reply[i : i + 4096] for i in range(0, len(reply), 4096)] or [""]
                        state.replies.append(
                            {"chat": cid, "turnId": tid, "text": reply, "parts": pieces}
                        )
                    chat["view"], chat["head"] = view, head
                    taken = {m["updateId"] for m in turn["messages"]}
                    chat["inbox"] = [m for m in chat["inbox"] if m["updateId"] not in taken]
                    chat["turn"] = None
                    nxt = self.open_turn(cid, chat) is not None
                return self.send(200, {"closed": True, "nextTurn": nxt})
            raise Reject(404, {"error": "no such route"})

        # -- /jobs --------------------------------------------------------
        def jobs(self, method, path, body):
            if method != "POST":
                raise Reject(405, {"error": "method not allowed"})
            if path == "/jobs":
                jobs = self.read_json(body).get("jobs")
                if not isinstance(jobs, list):
                    raise Reject(400, {"error": "jobs must be a list"})
                for j in jobs:
                    if not isinstance(j, dict) or not all(
                        isinstance(j.get(f), str)
                        for f in ("key", "compactor", "model", "system", "prompt")
                    ):
                        raise Reject(400, {"error": "bad job"})
                    want = hashlib.sha256(
                        "\0".join([j["compactor"], j["system"], j["prompt"]]).encode("utf-8")
                    ).hexdigest()
                    if j["key"] != want:
                        raise Reject(400, {"error": "bad key for job " + j["key"]})
                    if j["model"] not in state.models:
                        raise Reject(400, {"error": "model not allowed: " + j["model"]})
                queued = 0
                with state.lock:
                    for j in jobs:
                        if j["key"] not in state.jobs or j["key"] in state.failed_jobs:
                            state.failed_jobs.discard(j["key"])
                            state.jobs[j["key"]] = "summary:" + j["prompt"][:40]
                            queued += 1
                return self.send(202, {"queued": queued})
            if path == "/jobs/status":
                keys = self.read_json(body).get("keys")
                if (
                    not isinstance(keys, list)
                    or len(keys) > 1000
                    or not all(isinstance(k, str) for k in keys)
                ):
                    raise Reject(400, {"error": "keys must be at most 1000 strings"})
                with state.lock:
                    res = [
                        {"key": k, "status": "failed", "error": "model error (test)"}
                        if k in state.failed_jobs
                        else {"key": k, "status": "done", "text": state.jobs[k]}
                        if k in state.jobs
                        else {"key": k, "status": "unknown"}
                        for k in keys
                    ]
                return self.send(200, {"results": res})
            raise Reject(404, {"error": "no such route"})

        # -- /_test -------------------------------------------------------
        def test_route(self, method, path, query, body):
            if path == "/_test/count" and method == "GET":
                prefix = (query.get("prefix") or [""])[0]
                with state.lock:
                    n = sum(1 for r in state.log if r.split(" ", 1)[1].startswith(prefix))
                return self.send(200, {"count": n})
            if path == "/_test/requests" and method == "GET":
                with state.lock:
                    return self.send(200, {"requests": list(state.log)})
            if path == "/_test/reset" and method == "POST":
                with state.lock:
                    state.log.clear()
                return self.send(200, {"ok": True})
            if path == "/_test/turn" and method == "POST":
                req = self.read_json(body)
                cid, msgs = req.get("chat"), req.get("messages")
                if not isinstance(cid, int) or not isinstance(msgs, list):
                    raise Reject(400, {"error": "need chat and messages"})
                with state.lock:
                    chat = state.chat(cid)
                    have = {m["updateId"] for m in chat["inbox"]}
                    for m in msgs:
                        if m["updateId"] not in have:
                            chat["inbox"].append(m)
                    opened = self.open_turn(cid, chat)
                return self.send(200, {"turnId": opened, "opened": opened is not None})
            if path == "/_test/telegram_failures" and method == "POST":
                n = self.read_json(body).get("count")
                with state.lock:
                    state.telegram_failures = n
                return self.send(200, {"ok": True})
            if path == "/_test/fail_jobs" and method == "POST":
                keys = self.read_json(body).get("keys", [])
                with state.lock:
                    for k in keys:
                        state.jobs.setdefault(k, "")
                        state.failed_jobs.add(k)
                return self.send(200, {"ok": True})
            if path == "/_test/replies" and method == "GET":
                with state.lock:
                    return self.send(200, {"replies": list(state.replies)})
            if path.startswith("/_test/chat/") and method == "GET":
                try:
                    cid = int(path[len("/_test/chat/"):])
                except ValueError:
                    raise Reject(400, {"error": "bad chat id"})
                with state.lock:
                    return self.send(200, dict(state.chat(cid)))
            raise Reject(404, {"error": "no such test route"})

    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--token", default="fake-token")
    ap.add_argument("--exit-on-stdin-eof", action="store_true")
    args = ap.parse_args()
    state = State(args.token)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(state))
    srv.daemon_threads = True
    print(srv.server_address[1], flush=True)
    if args.exit_on_stdin_eof:

        def watch():
            sys.stdin.read()
            os._exit(0)

        threading.Thread(target=watch, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
