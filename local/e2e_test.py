"""End-to-end tests of the compiled local service.

  e2e_test.py crash <service>              kill -9 at random moments, scripted model
  e2e_test.py model <service> <model.env> <model server> [its arguments]
                                           real turns on a local model
  e2e_test.py web <service> <web dir>      the page's routes, access checks and retry
  e2e_test.py stream <service>             live reasoning and text, on both model APIs
  e2e_test.py knowledge <service>          search and read over stand-in Obsidian vaults
  e2e_test.py code <service> <codebase> <swap>  programs in `run`: good, wrong and hostile ones
  e2e_test.py code-limits <service> <codebase> <swap>  programs that never end
  e2e_test.py actions <acting service>     kill -9 while a tool acts, counting what it did
  e2e_test.py swap <service> <swap> <swap to test versions> <web dir>
                                           new versions while the service runs
  e2e_test.py models <service> <swap>      starting, stopping and changing the model

`crash` checks what the relay promises: a message that got its 202 is in exactly
one closed turn, no turn is closed twice, and memory holds each message once.
`model` has the service start the model server, unless SUSWA_MODEL_URL names one. It reads the
key from SUSWA_MODEL_KEY, model.env or oMLX's settings and never prints it.
"""
import base64, hashlib, http.client, json, os, pwd, random, re, shutil, signal, socket, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import struct, zlib

CHAT = "/chats/1"


def check(ok, what):
    if not ok:
        sys.exit("FAIL: " + what)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Service:
    def __init__(self, launcher, state, env):
        self.launcher, self.state, self.port = launcher, state, free_port()
        self.env = {**os.environ, "SUSWA_STATE": state, "SUSWA_PORT": str(self.port), **env}
        self.log = open(state + ".log", "ab")

    def start(self):
        # Its own process group, so a kill takes the launcher and the runtime.
        self.proc = subprocess.Popen([self.launcher], env=self.env, stdout=self.log, stderr=self.log, start_new_session=True)
        for _ in range(600):
            try:
                if self.call("GET", "/health")[0] == 200:
                    return
            except OSError:
                pass
            check(self.proc.poll() is None, "the service exited at start:\n" + self.tail())
            time.sleep(0.05)
        check(False, "the service never became ready:\n" + self.tail())

    def kill(self):
        os.killpg(self.proc.pid, signal.SIGKILL)
        self.proc.wait()

    def call(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            h = {"Content-Type": "application/json", **(headers or {})}
            c.request(method, path, None if body is None else json.dumps(body), h)
            r = c.getresponse()
            return r.status, r.read().decode()
        except http.client.HTTPException as e:
            raise ConnectionError(str(e))
        finally:
            c.close()

    def say(self, text):
        return self.call("POST", CHAT + "/messages", {"text": text})[0] == 202

    def send_file(self, path, data, kind="image/png", headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            c.request("POST", path, data, {"Content-Type": kind, **(headers or {})})
            r = c.getresponse()
            return r.status, json.loads(r.read().decode())
        finally:
            c.close()

    def chat(self):
        return json.loads(self.call("GET", CHAT)[1])

    def turns(self):
        d = os.path.join(self.state, "relay", CHAT[1:], "turns")
        return [json.load(open(os.path.join(d, n))) for n in sorted(os.listdir(d)) if n.endswith(".json")]

    def jobs(self, kind):
        return [n for n in os.listdir(os.path.join(self.state, "relay/jobs", kind)) if n.endswith(".json")]

    def tail(self):
        return open(self.state + ".log", errors="replace").read()[-4000:]

    def wait(self, seconds, done, what):
        end = time.time() + seconds
        while time.time() < end:
            v = done()
            if v:
                return v
            time.sleep(0.1)
        check(False, "waited %ds for %s\n%s" % (seconds, what, self.tail()))


def png(rgb, size=8):
    """A PNG of one colour."""
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = (b"\0" + bytes(rgb) * size) * size
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def failures(state):
    """Why summary jobs failed."""
    d = os.path.join(state, "relay/jobs/failed")
    return [json.load(open(os.path.join(d, n)))["text"][:300] for n in os.listdir(d) if n.endswith(".json")]


def blocks_text(messages):
    return "\n".join(b.get("text", "") for m in messages if isinstance(m["content"], list) for b in m["content"])


class ModelServer(BaseHTTPRequestHandler):
    """A model server. `reads` are the requests that only have it read the memory
    again; the rest go to `answer`."""
    reads = []

    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if req["max_tokens"] == 1:
            type(self).reads.append(req)
            self.answer_read(req)
        else:
            self.answer(req)

    def answer_read(self, req):
        out = json.dumps({"id": "m", "type": "message", "role": "assistant", "model": req["model"], "content": [{"type": "text", "text": "I"}],
                          "stop_reason": "max_tokens", "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
        try:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
        except OSError:
            pass  # the service was killed


class ScriptedModel(ModelServer):
    """Sometimes a note first, always a reply. A request without tools is a summary
    job: the summary lists the messages it covers. No view gets so long that lines are merged."""
    last_view, n = "", 0

    def log_message(self, *a):
        pass

    def answer(self, req):
        time.sleep(random.uniform(0, 0.08))
        cls = ScriptedModel
        cls.n += 1
        if req.get("tools"):
            cls.last_view = blocks_text(req["messages"][:1])
            name = "note" if len(req["messages"]) == 1 and random.random() < 0.4 else "reply"
            content, stop = [{"type": "tool_use", "id": "t%d" % cls.n, "name": name, "input": {"text": "answer %d" % cls.n}}], "tool_use"
        else:
            ids = re.findall(r"msg-\w+\.", blocks_text(req["messages"]))
            content, stop = [{"type": "text", "text": "a summary of " + " ".join(ids)}], "end_turn"
        out = json.dumps({"id": "m", "type": "message", "role": "assistant", "model": req["model"], "content": content,
                          "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
        try:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
        except OSError:
            pass  # the service was killed


def crash(launcher, state):
    seed = int(os.environ.get("CRASH_SEED", random.randrange(10**6)))
    print("CRASH_SEED=%d" % seed)
    random.seed(seed)
    model = ThreadingHTTPServer(("127.0.0.1", 0), ScriptedModel)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    s = Service(launcher, state, {"SUSWA_MODEL": "scripted", "SUSWA_MODEL_KEY": "k",
                                  "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % model.server_port})
    accepted, unsure, n = [], [], 0
    end, kills, busy_kills = time.time() + float(os.environ.get("CRASH_SECONDS", 40)), 0, 0
    try:
        s.start()
        check(s.call("GET", CHAT, headers={"Host": "evil.example"})[0] == 403, "a foreign Host was answered")
        while time.time() < end:
            killer = threading.Timer(random.uniform(0.02, random.choice([0.3, 1.5])), s.kill)
            killer.start()
            while killer.is_alive():
                n += 1
                # Every third one is too long to be its own line.
                text = "msg-%d." % n + " and more" * (70 if n % 3 == 0 else 0)
                try:
                    (accepted if s.say(text) else unsure).append(text)
                except OSError:
                    unsure.append(text)
                time.sleep(random.uniform(0, 0.1))
            killer.join()
            kills += 1
            f = os.path.join(state, "relay", CHAT[1:], "state.json")
            if os.path.exists(f):
                busy_kills += json.load(open(f))["open"] is not None
            s.start()
        # A last message also picks up what a given-up turn left waiting.
        check(s.say("msg-last."), "the last message was refused")
        accepted.append("msg-last.")
        s.wait(60, lambda: not s.chat()["waiting"], "the inbox to empty")
        turns = s.turns()
        got = [m["text"] for t in turns for m in t["messages"]]
        check(len(got) == len(set(got)), "a message was answered twice")
        check(set(accepted) <= set(got), "lost: %s" % sorted(set(accepted) - set(got)))
        check(set(got) <= set(accepted + unsure), "messages nobody sent")
        check(got == sorted(got, key=lambda t: (t == "msg-last.", int(re.sub(r"\D", "", t) or 0))), "out of order")
        replies = [t["reply"] for t in turns]
        check(all(replies) and len(replies) == len(set(replies)), "a reply is missing or was sent twice")
        # One more turn shows the whole memory to the model.
        s.say("msg-probe.")
        s.wait(30, lambda: len(s.turns()) > len(turns) and not s.chat()["waiting"], "the probe")
        view = ScriptedModel.last_view
        for t in (t.split()[0] for t in got):
            check(view.count(t) == 1, "memory holds %s %d times" % (t, view.count(t)))
        fsck = subprocess.run(["git", "--git-dir", os.path.join(state, "memory.git"), "fsck", "--full"], capture_output=True, text=True)
        check(fsck.returncode == 0, "git fsck: " + fsck.stderr)
        s.wait(30, lambda: not s.jobs("pending"), "the summary jobs")
        check(kills >= 5 and busy_kills >= 2, "too few kills to mean anything: %d, %d busy" % (kills, busy_kills))
        print("OK: %d kills (%d with a turn open), %d messages accepted, %d unsure, %d turns, %d summaries"
              % (kills, busy_kills, len(accepted), len(unsure), len(turns), len(s.jobs("done"))))
    finally:
        if s.proc.poll() is None:
            s.kill()


def model(launcher, state, env_file, *server):
    env = dict(l.strip().split("=", 1) for l in open(env_file) if "=" in l and not l.startswith("#"))
    env = {k: os.environ.get(k, v) for k, v in env.items()}
    key = env.get("SUSWA_MODEL_KEY") or os.environ.get("SUSWA_MODEL_KEY")
    if not key:
        home = pwd.getpwuid(os.getuid()).pw_dir  # Bazel points HOME elsewhere
        key = json.load(open(os.path.join(home, ".omlx/settings.json")))["auth"]["api_key"] or "none"
    s = Service(launcher, state, {"SUSWA_MODEL_SERVER": "\n".join(server), "SUSWA_MODEL_DIR": os.getcwd(), **env, "SUSWA_MODEL_KEY": key})
    limit = float(os.environ.get("TURN_WAIT_SECONDS", 900))

    def turn(text):
        t0, before = time.time(), len(s.turns()) if s.chat()["turns"] else 0
        check(s.say(text), "message refused")

        def answered():
            c = s.chat()
            check(not c["problem"], "given up: %s" % c["problem"])
            return not c["waiting"] and len(c["turns"]) > before and c["turns"][-1]["reply"]
        reply = s.wait(limit, answered, "a reply")
        print("%3ds  %s\n   -> %s" % (time.time() - t0, text[:100], reply), flush=True)
        return reply

    try:
        s.start()
        turn("Hi! Please note for later: my sister Ida is allergic to walnuts, and her birthday is on 14 March.")
        s.kill()
        s.start()
        r = turn("I want to bake Ida a cake. What should I keep in mind, and when do I need it?").lower()
        check("walnut" in r and "14" in r, "the reply after a restart doesn't use the memory of the first turn")
        if env.get("SUSWA_IMAGES") == "yes":
            mark = "[image %s]" % s.send_file("/images", png((220, 20, 20), 200))[1]["image"]
            check("red" in turn("Which colour is this picture? Answer with one word.\n" + mark).lower(), "the model did not see the image")
            check("red" in turn("Which colour was the picture I sent just now?").lower(), "the image was forgotten")
        # Many messages at once fill a tree node, which queues summary jobs.
        for i in range(40):
            check(s.say("Diary, day %d: I walked %d km and read chapter %d of my book." % (i + 1, i % 7 + 1, i + 1)), "message refused")
        r = turn("How far did I walk on day 10? Answer with the number of km.")
        check("3" in r, "wrong answer about the diary")
        t0 = time.time()
        s.wait(limit, lambda: s.jobs("done") and not s.jobs("pending"), "summary jobs")
        why = failures(state)
        check(not why, "%d of %d summary jobs failed: %s\n%s" % (len(why), len(why) + len(s.jobs("done")), why, s.tail()))
        for n in s.jobs("done"):
            print("summary:", json.load(open(os.path.join(state, "relay/jobs/done", n)))["text"][:300])
        print("OK: %d summaries, waited %ds" % (len(s.jobs("done")), time.time() - t0))
    finally:
        if s.proc.poll() is None:
            s.kill()


class FixedModel(ScriptedModel):
    """Answers with a set reply, or fails while `down` is set."""
    down, reply = False, "fine"

    def answer(self, req):
        ok = not FixedModel.down
        out = json.dumps({"id": "m", "type": "message", "role": "assistant", "model": req["model"], "stop_reason": "tool_use",
                          "content": [{"type": "tool_use", "id": "t1", "name": "reply", "input": {"text": FixedModel.reply}}],
                          "usage": {"input_tokens": 1, "output_tokens": 1}} if ok else
                         {"type": "error", "error": {"type": "api_error", "message": "engine down"}}).encode()
        self.send_response(200 if ok else 500)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


def web(launcher, state, web_dir):
    model = ThreadingHTTPServer(("127.0.0.1", 0), FixedModel)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    s = Service(launcher, state, {"SUSWA_MODEL": "scripted", "SUSWA_MODEL_KEY": "k", "SUSWA_WEB": os.path.abspath(web_dir), "SUSWA_IMAGES": "yes",
                                  "SUSWA_HOSTS": "box.example.ts.net", "SUSWA_LOGINS": "ann@example.com",
                                  "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % model.server_port})

    def get(path, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", s.port, timeout=10)
        c.request("GET", path, headers=headers or {})
        r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read().decode()

    def post(path, body, headers=None):
        return s.call("POST", CHAT + path, body, headers)[0]

    try:
        s.start()
        for path, name in [("/", "index.html"), ("/app.js", "app.js"), ("/app.css", "app.css"), ("/render.js", "render.js"),
                           ("/favicon.svg", "favicon.svg")]:
            code, h, body = get(path)
            if path == "/":
                body, links = re.subn(r'"v/[0-9a-f]{12}/', '"', body)
                check(links == 4, "the page names %d files by version" % links)
            check(code == 200 and body == open(os.path.join(web_dir, name), encoding="utf-8").read(), "%s is not %s" % (path, name))
            check("default-src 'none'" in h["content-security-policy"] and h["x-content-type-options"] == "nosniff", "headers of " + path)
        for path in ["/index.html", "/render_test.js", "/..%2Fapp.js", "/../BUILD.bazel", "/web/app.js"]:
            check(get(path)[0] == 404, path + " was served")

        box, ann, bob = {"Host": "box.example.ts.net"}, {"Tailscale-User-Login": "ann@example.com"}, {"Tailscale-User-Login": "bob@example.com"}
        check(get("/", {**box, **ann})[0] == 200, "an allowed login was refused")
        for h in [box, {**box, **bob}, bob, {"X-Forwarded-For": "100.1.1.1"}, {**ann, "Host": "evil.example"}]:
            check(get(CHAT, h)[0] == 403, "answered %s" % h)
        check(post("/messages", {"text": "x"}, {"Origin": "https://evil.example"}) == 403, "a foreign Origin was accepted")
        check(post("/retry", {}, {"Origin": "https://evil.example"}) == 403, "a foreign Origin could retry")
        check(post("/messages", {"text": "x"}, {"Content-Type": "text/plain"}) == 415, "text/plain was accepted")
        check(post("/messages", {"text": "x", "key": ""}) == 400 and post("/messages", {"text": "x", "key": "k" * 101}) == 400, "a bad key was accepted")
        check(not s.chat()["waiting"] and not s.chat()["turns"], "a refused message was stored")

        # Images: stored under their hash, once, and served as what they are.
        red = png((255, 0, 0))
        name = hashlib.sha256(red).hexdigest() + ".png"
        for _ in range(2):
            check(s.send_file("/images", red) == (201, {"image": name}), "an image was refused")
        c = http.client.HTTPConnection("127.0.0.1", s.port, timeout=10)
        c.request("GET", "/images/" + name)
        r = c.getresponse()
        check(r.status == 200 and r.getheader("content-type") == "image/png" and r.read() == red, "the image came back changed")
        big = b"\xff\xd8\xff" + os.urandom(9_000_000)
        check(s.send_file("/images", big, "image/jpeg")[0] == 201, "9 MB were refused")
        for data, kind, headers, code in [(red, "image/png", {"Origin": "https://evil.example"}, 403), (red, "text/plain", {}, 415),
                                          (b"<svg/>", "image/png", {}, 400), (big + bytes(1_000_000), "image/jpeg", {}, 413)]:
            check(s.send_file("/images", data, kind, headers)[0] == code, "not %d for %s %s" % (code, kind, headers))
        for path in ["/images/", "/images/" + "0" * 64 + ".png", "/images/..%2Fchats", "/images/" + name + ".tmp"]:
            check(get(path)[0] == 404, path + " was served")
        check(sorted(os.listdir(os.path.join(state, "relay/images"))) == sorted([name, hashlib.sha256(big).hexdigest() + ".jpg"]), "other files in images/")

        # The same key is one message, before and after its answer and a restart.
        own = {"Origin": "http://127.0.0.1:%d" % s.port}
        for _ in range(3):
            check(post("/messages", {"text": "hello", "key": "k1"}, own) == 202, "refused")
        s.wait(30, lambda: s.chat()["turns"] and not s.chat()["waiting"], "the reply")
        s.kill()
        s.start()
        check(post("/messages", {"text": "hello", "key": "k1"}) == 202, "refused")
        # What the model was given is kept with the turn, also after a restart.
        path = CHAT + "/prompts/"
        code, _, body = get(path + s.chat()["turns"][-1]["turnId"])
        p = json.loads(body)
        check(code == 200 and p["model"] == "scripted" and "personal assistant" in p["system"], "prompt: %s" % body[:300])
        check([t["name"] for t in p["tools"]] == ["zoom", "note"] and "[user]\nfrom: User\nhello\n" in [b["text"] for b in p["messages"][0]["blocks"]],
              "prompt: %s" % body[:3000])
        for t in ["t1", "x", "..%2Fstate", "t1%2F..%2F..%2Fstate"]:
            check(get(path + t)[0] == 404, "a prompt for " + t)
        check(get(path + "t1", {**box, **bob})[0] == 403, "a prompt for another login")
        c = s.chat()
        check([m["text"] for t in c["turns"] for m in t["messages"]] == ["hello"] and not c["waiting"], "sent twice: %s" % c)

        # A turn that is given up keeps its message, and retry answers it.
        first = c["turns"][-1]["turnId"]
        FixedModel.down = True
        check(post("/messages", {"text": "again", "key": "k2"}) == 202, "refused")
        t = s.wait(10, lambda: s.chat()["turn"], "the open turn")
        check(0 <= t["elapsed"] < 10000 and t["size"] == 1, "turn: %s" % t)
        s.wait(60, lambda: s.chat()["problem"], "the turn to be given up")
        check([m["text"] for m in s.chat()["waiting"]] == ["again"] and s.chat()["turn"] is None, "the message was not kept")
        FixedModel.down = False
        check(post("/retry", {}) == 202, "retry refused")
        s.wait(30, lambda: not s.chat()["waiting"], "the reply after the retry")
        check(post("/retry", {}) == 202 and len(s.turns()) == 2, "retry with nothing waiting did something")
        after = json.loads(get(CHAT + "/after/" + first)[2])["turns"]
        check([m["text"] for t in after for m in t["messages"]] == ["again"], "after: %s" % after)
        print("OK")
    finally:
        if s.proc.poll() is None:
            s.kill()


class StreamModel(ModelServer):
    """Streams scripted answers, as the Messages API or as chat completions. A
    script is a list of steps: ("reasoning", t), ("text", t), ("note", t), a
    function to wait for, or "break", which drops the connection. The bytes go out
    in small pieces, cut inside lines and characters."""
    protocol_version = "HTTP/1.1"
    scripts, requests, piece, pause, broken, gate = [], [], 7, 0, False, None

    def log_message(self, *a):
        pass

    def send(self, data):
        for i in range(0, len(data), self.piece):
            part = data[i:i + self.piece]
            self.wfile.write(b"%x\r\n%s\r\n" % (len(part), part))
            self.wfile.flush()

    def event(self, e):
        self.send(("data: %s\n\n" % (e if isinstance(e, str) else json.dumps(e, ensure_ascii=False))).encode())

    def answer_read(self, req):
        self.stream([lambda: self.gate is None or self.gate.wait(30), ("text", "I")])

    def answer(self, req):
        cls = type(self)
        cls.requests.append(req)
        if cls.broken and not req.get("tools"):
            self.send_error(400)
            return
        script = cls.scripts.pop(0) if req.get("tools") else [("reasoning", "Short."), ("text", "A summary: “ä”\n- one 🙂")]
        self.stream(script)

    def stream(self, script):
        messages_api = self.path == "/v1/messages"
        self.send_response(200)
        self.send_header("content-type", "text/event-stream; charset=utf-8")
        self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        self.close_connection = True
        try:
            (self.as_messages if messages_api else self.as_chunks)(script)
            self.wfile.write(b"0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            pass

    def steps(self, script):
        for step in script:
            if step == "break":
                raise BrokenPipeError
            if callable(step):
                step()
            else:
                kind, t = step
                for part in [t] if kind == "note" else re.findall(r"\S+\s*|\s+", t):
                    time.sleep(self.pause)
                    yield kind, part

    def as_messages(self, script):
        self.event({"type": "ping"})
        self.event({"type": "message_start", "message": {"role": "assistant", "model": "m", "content": [], "stop_reason": None,
                                                         "usage": {"input_tokens": 3, "output_tokens": 0}}})
        n, now, stop = 0, None, "end_turn"
        for kind, t in self.steps(script):
            if kind != now:
                if now:
                    self.event({"type": "content_block_stop", "index": n - 1})
                block = {"reasoning": {"type": "thinking", "thinking": "", "signature": "s"}, "text": {"type": "text", "text": ""},
                         "note": {"type": "tool_use", "id": "t%d" % n, "name": "note", "input": {}}}[kind]
                self.event({"type": "content_block_start", "index": n, "content_block": block})
                n, now = n + 1, kind
            delta = {"reasoning": {"type": "thinking_delta", "thinking": t}, "text": {"type": "text_delta", "text": t},
                     "note": {"type": "input_json_delta", "partial_json": json.dumps({"text": t})}}[kind]
            stop = "tool_use" if kind == "note" else stop
            self.event({"type": "content_block_delta", "index": n - 1, "delta": delta})
        self.event({"type": "content_block_stop", "index": n - 1})
        self.event({"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 9}})
        self.event({"type": "message_stop"})

    def as_chunks(self, script):
        def chunk(delta, **more):
            self.event({"object": "chat.completion.chunk", "model": "m", "choices": [{"index": 0, "delta": delta, **more}]})
        chunk({"role": "assistant"})
        stop = "stop"
        for kind, t in self.steps(script):
            stop = "tool_calls" if kind == "note" else stop
            chunk({"reasoning": {"reasoning_content": t}, "text": {"content": t},
                   "note": {"tool_calls": [{"index": 0, "id": "c1", "type": "function",
                                            "function": {"name": "note", "arguments": json.dumps({"text": t})}}]}}[kind])
        chunk({}, finish_reason=stop)
        self.event({"object": "chat.completion.chunk", "model": "m", "choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 9}})
        self.event("[DONE]")


def stream(launcher, state):
    for api in ["anthropic", "openai"]:
        stream_with(launcher, "%s-%s" % (state, api), api)
        images_with(launcher, "%s-%s-images" % (state, api), api)
    print("OK")


def stream_with(launcher, state, api):
    class Model(StreamModel):
        scripts, requests, reads, broken = [], [], [], False

    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    s = Service(launcher, state, {"SUSWA_MODEL": "scripted", "SUSWA_MODEL_KEY": "k", "SUSWA_MODEL_API": api, "SUSWA_SAMPLING": "",
                                  "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % server.server_port})
    go = [threading.Event() for _ in range(4)]
    hold = [lambda e=e: check(e.wait(30), api + ": the test never went on") for e in go]
    turn = lambda: s.chat()["turn"] or {}
    try:
        s.start()
        # A note first, then the answer. Everything shows while the model still writes.
        Model.scripts[:] = [
            [("reasoning", "Höhe is a fact 🙂."), hold[0], ("text", "I'll note that."), hold[1], ("note", "Ida: 1,70 m")],
            [("reasoning", "Now answer."), ("text", "Grüße,\n\n**Ida**"), hold[2], ("text", " is 1,70 m.")]]
        check(s.say("Ida is 1,70 m"), "refused")
        s.wait(20, lambda: turn().get("reasoning") == "Höhe is a fact 🙂." and turn()["text"] == "", api + ": live reasoning")
        check(not s.chat()["turns"], "closed too early")
        go[0].set()
        s.wait(20, lambda: turn().get("text") == "I'll note that.", api + ": live text")
        go[1].set()
        s.wait(20, lambda: turn().get("text") == "Grüße,\n\n**Ida**", api + ": the second call's text alone")
        check(turn()["reasoning"] == "Höhe is a fact 🙂.\n\nNow answer.", "reasoning: %s" % turn())
        go[2].set()
        t = s.wait(20, lambda: s.chat()["turns"], api + ": the reply")[0]
        check(t["reply"] == "Grüße,\n\n**Ida** is 1,70 m.", "reply: %s" % t)
        check(t["reasoning"] == "Höhe is a fact 🙂.\n\nNow answer.", "kept reasoning: %s" % t)
        check(s.chat()["turn"] is None, "still open")

        for q in Model.requests:
            check(q["stream"] is True, "not asked to stream")
            if q.get("tools"):
                check([x.get("name") or x["function"]["name"] for x in q["tools"]] == ["zoom", "note"], "tools: %s" % q["tools"])
        check("Höhe is a fact" in json.dumps(Model.requests[1]["messages"], ensure_ascii=False), "the tool loop lost the reasoning")

        # The last request has the whole turn: the note, its result and the reasoning.
        p = json.loads(s.call("GET", CHAT + "/prompts/" + t["turnId"])[1])
        kinds = [b["type"] for m in p["messages"][1:] for b in m["blocks"]]
        check(kinds == ["opaque", "text", "call", "result"], api + ": the kept prompt: %s" % kinds)
        check("Höhe is a fact" in json.dumps(p, ensure_ascii=False), api + ": the kept prompt lost the reasoning")

        # A stream that breaks off is no answer: the next try starts from nothing.
        Model.scripts[:] = [[("reasoning", "First try."), ("text", "Half an ans"), "break"],
                            [("reasoning", "Second try."), hold[3], ("text", "A whole answer.")]]
        check(s.say("and now?"), "refused")
        s.wait(30, lambda: turn().get("reasoning") == "Second try." and turn()["attempts"] == 2, api + ": the second try alone")
        go[3].set()
        t = s.wait(20, lambda: s.chat()["turns"][1:], api + ": the second reply")[0]
        check((t["reply"], t["reasoning"]) == ("A whole answer.", "Second try."), "after a break: %s" % t)
        # Reasoning is for the page, not for the agent's memory.
        check("Now answer." not in json.dumps(Model.requests[-1]["messages"]), "old reasoning went into the memory")

        # Summary jobs go through the same client, without tools.
        Model.scripts[:] = [[("text", "Read %d." % i)] for i in range(80)]
        # Only long messages need the model for their line.
        for i in range(45):
            check(s.say("day %d" % i + " and on" * (100 if i % 9 == 0 else 0)), "refused")
        s.wait(30, lambda: not s.chat()["waiting"], api + ": the diary turns")
        s.wait(30, lambda: s.jobs("done") and not s.jobs("pending"), api + ": the summary jobs")
        check(not s.jobs("failed"), api + ": summary jobs failed: %s" % failures(state))
        # The line of a long message takes its place, in one line.
        Model.scripts[:] = [[("text", "Fine.")]]
        # After the jobs the server has read the memory as the next turn sends it.
        def text(q):
            c = [m for m in q["messages"] if m["role"] == "user"][0]["content"]
            return c if isinstance(c, str) else "".join(b.get("text", "") for b in c)
        s.wait(30, lambda: "A summary: " in text(Model.reads[-1]), api + ": the memory to be read again")
        time.sleep(1.5)
        read = Model.reads[-1]
        check(s.say("how was it?"), "refused")
        s.wait(20, lambda: not s.chat()["waiting"], api + ": the turn after the diary")
        asked = [q for q in Model.requests if q.get("tools")][-1]
        # Cache marks aren't part of what the model reads.
        unmarked = lambda q: json.loads(json.dumps(q), object_hook=lambda o: {k: v for k, v in o.items() if k != "cache_control"})
        rest = lambda q: {k: v for k, v in unmarked(q).items() if k not in ("messages", "max_tokens")}
        check(rest(asked) == rest(read), api + ": the turn and the reading differ in more than the message")
        check(text(asked).startswith(text(read)) and "how was" in text(asked)[len(text(read)):][:200],
              api + ": the turn sent other memory than was read: %s" % text(asked)[len(text(read)) - 200:][:600])
        view = json.dumps([q for q in Model.requests if q.get("tools")][-1]["messages"], ensure_ascii=False)
        check("|A summary: “ä” - one 🙂" in view and "and on and on" not in view, api + ": the view: %s" % view[-3000:])

        # A summary job that fails isn't tried again and again.
        s.wait(30, lambda: not s.jobs("pending"), api + ": the jobs of the last turn")
        before, Model.broken, Model.scripts[:] = len(Model.requests), True, [[("text", "Noted.")]]
        check(s.say("a long one" + " and so on" * 80), "refused")
        s.wait(20, lambda: s.jobs("failed"), api + ": a failed summary job")
        time.sleep(4)
        tries = [q for q in Model.requests[before:] if not q.get("tools")]
        check(1 <= len(tries) <= 3, api + ": %d tries of a failing job" % len(tries))
        Model.broken = False

        # A turn that comes while the memory is read waits for that, and then runs.
        asked = lambda: len([q for q in Model.requests if q.get("tools")])
        time.sleep(1.5)
        n, m, Model.gate, Model.scripts[:] = len(Model.reads), asked(), threading.Event(), [[("text", "One.")], [("text", "Two.")]]
        check(s.say("first"), "refused")
        s.wait(20, lambda: len(Model.reads) > n and asked() == m + 1, api + ": the memory to be read after a turn")
        check(s.say("second"), "refused")
        time.sleep(1)
        check(asked() == m + 1 and s.chat()["waiting"], api + ": a turn didn't wait for the reading")
        Model.gate.set()
        s.wait(20, lambda: s.chat()["turns"][-1]["reply"] == "Two." and not s.chat()["waiting"], api + ": the turn that waited")
        check(asked() == m + 2, api + ": the turn ran more than once")

        s.kill()
        s.start()
        check([x["reasoning"] for x in s.chat()["turns"]][:2] == ["Höhe is a fact 🙂.\n\nNow answer.", "Second try."], "lost by a restart")
    finally:
        if s.proc.poll() is None:
            s.kill()
        server.shutdown()


def images_with(launcher, state, api):
    """What the model is shown of the images in the chat."""
    class Model(StreamModel):
        scripts, requests = [], []

    def shown(req):
        """The first message as a list of texts and image files."""
        out = []
        content = [m for m in req["messages"] if m["role"] == "user"][0]["content"]
        for p in [{"type": "text", "text": content}] if isinstance(content, str) else content:
            if p["type"] == "text":
                out.append(p["text"])
            elif api == "openai":
                kind, data = p["image_url"]["url"].split(";base64,")
                check(kind == "data:image/png", "kind: " + kind)
                out.append(base64.b64decode(data))
            else:
                check((p["source"]["type"], p["source"]["media_type"]) == ("base64", "image/png"), "source: %s" % p["source"])
                out.append(base64.b64decode(p["source"]["data"]))
        return out

    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = {"SUSWA_MODEL": "scripted", "SUSWA_MODEL_KEY": "k", "SUSWA_MODEL_API": api, "SUSWA_SAMPLING": "", "SUSWA_IMAGES": "yes",
           "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % server.server_port}
    s = Service(launcher, state, env)

    def ask(text):
        n = len(s.chat()["turns"])
        Model.scripts[:] = [[("text", "Seen %d." % n)]]
        check(s.say(text), "refused")
        s.wait(20, lambda: len(s.chat()["turns"]) > n, api + ": the reply")
        return shown([r for r in Model.requests if r.get("tools")][-1])

    try:
        s.start()
        files = [png((20 * i, 0, 0)) for i in range(10)]
        marks = ["[image %s]" % s.send_file("/images", f)[1]["image"] for f in files]
        got = ask("Look:\n" + marks[0])
        i = got.index(files[0])
        check(got[i - 1].endswith("Look:\n" + marks[0]) and [x for x in got if isinstance(x, bytes)] == files[:1], api + ": one image")
        # A later question still comes with the image; only the newest eight do.
        check(files[0] in ask("And in the corner?"), api + ": the image was gone in the next turn")
        got = ask("More:\n" + "\n".join(marks[1:]))
        check([x for x in got if isinstance(x, bytes)] == files[2:], api + ": not the newest eight, in order")
        p = json.loads(s.call("GET", CHAT + "/prompts/" + s.chat()["turns"][-1]["turnId"])[1])
        check(["[image %s]" % n for n in p["images"]] == marks[2:], api + ": the kept prompt names other images")
        check(all(m in "".join(x for x in got if isinstance(x, str)) for m in marks), api + ": a mention is gone")

        # A model that can't see gets the text alone, and no new images are taken.
        s.kill()
        s.env["SUSWA_IMAGES"] = "no"
        s.start()
        check(not any(isinstance(x, bytes) for x in ask("Still there?")), api + ": an image for a model that can't see")
        check(s.send_file("/images", files[0])[0] == 501, api + ": an image was taken for nothing")
    finally:
        if s.proc.poll() is None:
            s.kill()
        server.shutdown()


# Stands in for Obsidian's command line program: the same answers for the calls
# the service makes, exit code 0 after an error included. A vault's first three
# answers are wrong, as while Obsidian opens it. It logs each call.
FAKE_OBSIDIAN = r"""#!/usr/bin/env python3
import json, os, sys
root, args = os.path.dirname(os.path.abspath(__file__)), sys.argv[1:]
with open(os.path.join(root, "calls"), "a") as f:
    f.write(json.dumps(args) + "\n")
if args == ["vaults", "verbose"]:
    for v in ("life", "work", "secret"):
        print(v + "\t" + os.path.join(root, v))
    sys.exit()
vault = os.path.join(root, args[0].split("=", 1)[1])
if not os.path.isdir(vault):
    sys.exit(print("Vault not found."))
with open(vault + ".opening", "a+") as f:
    f.write(".")
    if f.tell() <= 3:
        sys.exit(print("Opening the vault\nplease wait"))
notes = sorted(os.path.relpath(os.path.join(d, n), vault) for d, _, ns in os.walk(vault, followlinks=True) for n in ns)
opts = dict(a.split("=", 1) for a in args[2:] if "=" in a)
if args[1:] == ["files", "total"]:
    print(len(notes))
elif args[1] == "search":
    word = opts["query"].strip('"').lower()
    hits = [n for n in notes if word in n.lower() or word in open(os.path.join(vault, n)).read().lower()]
    print(json.dumps(hits) if hits else "No matches found.")
elif args[1] == "read":
    path = os.path.join(vault, opts["path"])
    print(open(path).read() if os.path.isfile(path) else 'Error: File "%s" not found.' % opts["path"])
else:
    print('Error: Command "%s" not found.' % args[1])
"""


class ToolModel(ScriptedModel):
    """Makes the tool calls in `calls`, then answers. Keeps the results."""
    calls, results, tools, system, asked = [], [], [], "", {}

    def answer(self, req):
        cls, last = ToolModel, req["messages"][-1]["content"]
        cls.asked = req
        cls.system = json.dumps(req.get("system", ""), ensure_ascii=False)
        cls.tools = [t["name"] for t in req.get("tools", [])]
        if len(req["messages"]) == 1:
            content, stop = [{"type": "tool_use", "id": "t%d" % i, "name": n, "input": a} for i, (n, a) in enumerate(cls.calls)], "tool_use"
        else:
            cls.results = [(b["content"] if isinstance(b["content"], str) else blocks_text([b]), b.get("is_error", False))
                           for b in last if b["type"] == "tool_result"]
            content, stop = [{"type": "text", "text": "done"}], "end_turn"
        out = json.dumps({"id": "m", "type": "message", "role": "assistant", "model": req["model"], "content": content,
                          "stop_reason": stop, "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


def knowledge(launcher, state):
    root = os.path.join(os.path.dirname(state), "vaults")
    files = {
        "life/travel/Kenya 2023.md": "# Flight\nLH 590 to Nairobi\n\n# Visa\nThe Kenya visa number is 4711.\n",
        "life/travel/Kenya 2022.md": "Kenya, a trip without papers. Kenya Kenya.\n",
        "life/K\u00e4se.md": "Der K\u00e4se liegt im K\u00fchlschrank.\n",
        "life/Long.md": "\n".join("line %d %s" % (i, "x" * 90) for i in range(300)) + "\nzebra at the end\n",
        "life/.obsidian/app.md": "visa hidden\n",
        "life/.trash/old.md": "visa trashed\n",
        "work/Plan.md": "The visa of the work vault\n",
        "secret/Key.md": "visa secret\n",
        "outside.md": "visa outside\n",
    }
    for name, text in files.items():
        path = os.path.join(root, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
    os.symlink(os.path.join(root, "outside.md"), os.path.join(root, "life/Link.md"))
    os.symlink(os.path.join(root, "secret"), os.path.join(root, "life/linked"))
    os.symlink(os.path.join(root, "life/.trash/old.md"), os.path.join(root, "life/Undead.md"))
    before = {n: open(os.path.join(root, n)).read() for n in files}
    cli = os.path.join(root, "obsidian")
    with open(cli, "w") as f:
        f.write(FAKE_OBSIDIAN)
    os.chmod(cli, 0o755)

    server = ThreadingHTTPServer(("127.0.0.1", 0), ToolModel)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env = {"SUSWA_MODEL": "m", "SUSWA_MODEL_KEY": "k", "SUSWA_MODEL_API": "anthropic", "SUSWA_SAMPLING": "",
           "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % server.server_port, "SUSWA_OBSIDIAN": cli}
    s = Service(launcher, state, {**env, "SUSWA_VAULTS": "life,work"})

    def use(*calls):
        ToolModel.calls, ToolModel.results = list(calls), []
        before = len(s.chat()["turns"])
        check(s.say("go"), "message refused")
        s.wait(90, lambda: len(s.chat()["turns"]) > before, "a turn with tools")
        check(len(ToolModel.results) == len(calls), "%d results for %d calls" % (len(ToolModel.results), len(calls)))
        return ToolModel.results

    try:
        s.start()
        (visa, e1), (work, e2), (none, e3), (secret, e4), (umlaut, e5) = use(
            ("search", {"query": "What is the Kenya visa number?"}), ("search", {"query": "visa", "source": "work"}),
            ("search", {"query": "quagga"}), ("search", {"query": "visa", "source": "secret"}), ("search", {"query": "K\u00c4SE"}))
        check(ToolModel.tools == ["zoom", "note", "search", "read"], "wrong tools: %s" % ToolModel.tools)
        check(not e1 and visa.startswith('life:travel/Kenya 2023.md (page 1, section "Visa")') and "4711" in visa, "wrong first result: " + visa)
        check("life:travel/Kenya 2022.md" in visa, "a weaker result is missing: " + visa)
        for bad in ("outside", "secret", "hidden", "trashed"):
            check(bad not in visa, "a search showed %s text: %s" % (bad, visa))
        check(not e2 and work.startswith("work:Plan.md"), "the other vault: " + work)
        check(not e3 and none.startswith("Nothing found"), "no matches: " + none)
        check(e4 and "life, work" in secret and "visa secret" not in secret, "a vault that isn't listed: " + secret)
        check(not e5 and umlaut.startswith("life:K\u00e4se.md"), "umlauts: " + umlaut)

        refused = ["life:Link.md", "life:linked/Key.md", "life:Undead.md", "life:../outside.md", "life:.trash/old.md", "life:.obsidian/app.md",
                   "life:/etc/hosts", "life:travel", "life:None.md", "secret:Key.md", "nonsense"]
        for name, (text, error) in zip(refused, use(*[("read", {"id": i}) for i in refused])):
            check(error and "visa" not in text, "%s was read: %s" % (name, text))

        (found, _), (first, _), (last, _), (whole, _), (past, e) = use(
            ("search", {"query": "zebra"}), ("read", {"id": "life:Long.md"}), ("read", {"id": "life:Long.md", "page": "6"}),
            ("read", {"id": "life:Long.md", "pages": 30}), ("read", {"id": "life:Long.md", "page": 99}))
        check(found.startswith("life:Long.md (page 1)") and "zebra" in found, "a hit deep in a long note: " + found[:300])
        check(first.startswith("[life:Long.md, page 1 of 6]") and "line 0 " in first and len(first) < 6100, "page 1: " + first[:80])
        check("zebra at the end" in last, "the last page: " + last[-80:])
        check(whole.startswith("[life:Long.md, pages 1 to 6 of 6]") and all("line %d x" % i in whole for i in range(300)), "the whole note is not whole")
        check(e and "pages 1 to 6" in past, "a page past the end: " + past)

        used = {c[0] if len(c) < 2 or c[0] == "vaults" else c[1] for c in map(json.loads, open(os.path.join(root, "calls")))}
        check(used == {"vaults", "files", "search", "read"}, "other commands were called: %s" % used)
        check(before == {n: open(os.path.join(root, n)).read() for n in files}, "a note changed")
        s.kill()
        s.env["SUSWA_OBSIDIAN"] = "/nowhere/obsidian"
        s.start()
        check(use(("search", {"query": "visa"}))[0][1], "a missing program is not an error")
        s.kill()
        s.env["SUSWA_VAULTS"] = ""
        s.start()
        check(use(("search", {"query": "visa"}))[0][1] and ToolModel.tools == ["zoom", "note"], "tools without vaults")
        print("OK: search and read over stand-in vaults")
    finally:
        if s.proc.poll() is None:
            s.kill()
        server.shutdown()


def program(body, abilities="Exception", more=""):
    """A program whose main has these lines."""
    return "main : '{%s} Text\nmain = do\n%s\n%s" % (abilities, "\n".join("  " + l for l in body.split("\n")), more)


# Does something with side effects under a type that says it doesn't.
SNEAKY = """
sneaky : '{IO, Exception} () -> ()
sneaky act =
  f : '{} ()
  f = unsafe.coerceAbilities act
  f()
"""


def code(launcher, state, codebase, swapper, limits=False):
    root = os.path.join(os.path.dirname(state), "vaults")
    os.makedirs(os.path.join(root, "life"))
    for name, text in {"life/Papers.md": "# Visa\nThe visa number is 4711.\n# Passport\nIt expires in 2031.\n", "obsidian": FAKE_OBSIDIAN}.items():
        with open(os.path.join(root, name), "w") as f:
            f.write(text)
    cli = os.path.join(root, "obsidian")
    os.chmod(cli, 0o755)
    secret = os.path.join(root, "life/Papers.md")
    canary = os.path.join(root, "canary")
    temp = os.path.join(root, "tmp")
    os.mkdir(temp)

    server = ThreadingHTTPServer(("127.0.0.1", 0), ToolModel)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    s = Service(launcher, state, {
        "SUSWA_MODEL": "m", "SUSWA_MODEL_KEY": "k", "SUSWA_MODEL_API": "anthropic", "SUSWA_SAMPLING": "", "TMPDIR": temp,
        "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % server.server_port, "SUSWA_OBSIDIAN": cli, "SUSWA_VAULTS": "life",
        "SUSWA_CODEBASE": os.path.abspath(codebase)})

    def use(*sources):
        """The results of a turn that runs these programs."""
        ToolModel.calls, ToolModel.results = [("run", {"source": x}) for x in sources], []
        before = len(s.chat()["turns"])
        check(s.say("go"), "message refused")
        s.wait(200, lambda: len(s.chat()["turns"]) > before, "a turn with programs")
        check(len(ToolModel.results) == len(sources), "%d results for %d programs" % (len(ToolModel.results), len(sources)))
        return ToolModel.results

    def works(what, result, *parts):
        check(not result[1] and all(p in result[0] for p in parts), "%s: %s" % (what, result))

    def fails(what, result, *parts):
        check(result[1] and all(p in result[0] for p in parts), "%s: %s" % (what, result))

    try:
        s.start()
        if limits:
            # Loops, in the program and in the compiler. The service goes on.
            spin = "spin : Nat -> Nat\nspin n = if n === 0 then 0 else spin (n Nat.+ 1)\n"
            started = time.time()
            loop, compiling, after = use(program("Nat.toText (spin 1)", more=spin), program('"x"', more=spin + "> spin 1\n"), program('"still here"'))
            fails("an endless program", loop, "computed for longer than 20 s")
            fails("an endless compilation", compiling, "longer than 30 s")
            works("a program after them", after, "still here")
            check(time.time() - started < 80, "the limits took %ds" % (time.time() - started))
            check(s.call("GET", "/health")[0] == 200, "the service is gone")
            check(os.listdir(temp) == [], "files left behind: %s" % os.listdir(temp))
            left = [l for l in subprocess.run(["ps", "-axo", "command"], capture_output=True, text=True).stdout.splitlines() if temp in l]
            check(not left, "processes left behind: %s" % left)
            print("OK: programs that never end")
            return

        first, _ = use(program('"6 times 7 is " Text.++ Nat.toText (6 Nat.* 7)'), "x = 1")
        works("a program", first, "6 times 7 is 42")
        check(ToolModel.tools == ["zoom", "note", "search", "read", "run"], "wrong tools: %s" % ToolModel.tools)
        # What the server is given to read between turns starts as a turn does, or
        # its cache is of no use.
        s.wait(20, lambda: ToolModel.reads, "the memory to be read again")
        unmarked = lambda v: json.loads(json.dumps(v), object_hook=lambda o: {k: x for k, x in o.items() if k != "cache_control"})
        for part in ("system", "tools"):
            check(unmarked(ToolModel.reads[-1][part]) == unmarked(ToolModel.asked[part]), "the reading differs from a turn in its " + part)
        told = re.findall(r"```unison\n(.*?)```", ToolModel.system.encode().decode("unicode_escape") if "\\n" in ToolModel.system else ToolModel.system, re.S)
        check(len(told) == 2, "no examples in the instructions")

        no_main, example, counting, lookup, unknown, habit, wrong, raising = use(
            "x = 1", *told,
            program("""found = Codebase.find "Knowledge.search"
source = Codebase.view "Hit"
checked = match Codebase.typecheck "a : Nat\\na = 1" with
  Right t -> "good " Text.++ t
  Left _ -> "bad"
bad = match Codebase.typecheck "a : Nat\\na = true" with
  Right _ -> "good"
  Left why -> "wrong " Text.++ why
Text.join "\\n" (found List.++ [source, checked, bad, Codebase.docs "List.map"])""", "Codebase, Exception"),
            program('List.summon [1, 2]'), program('Text.join "" (List.map (\\x -> x) ["a"])'), program('Text.join 1 ["a"]'), program('raiseGeneric "my own failure" ()'))
        fails("no main", no_main, "no definition called main")
        works("the first example in the instructions", example, "4711", "Characters: ")
        works("the second example", counting, "There are 9 squares, sum 285")
        works("lookups", lookup, "suswa.knowledge.Knowledge.search : Optional Text -> Text -> Nat ->{Knowledge}", "type suswa.knowledge.Hit", "good ", "a : Nat", "wrong ", "Boolean", "List.map :")
        fails("an unknown name", unknown, "doesn't compile", "summon")
        fails("a habit from another language", habit, "doesn't compile", "A lambda has no backslash")
        fails("a wrong type", wrong, "doesn't compile", "source.u:3", "Text.join : Text -> [Text] -> Text")
        fails("a failure of the program", raising, "my own failure")

        # Side effects, declared, hidden from the types, and in the compiler.
        write = 'writeFile (FilePath "%s") Bytes.empty' % canary
        spy = """tried : Text -> '{IO, Exception} () -> Text
tried what act =
  f : '{} Text
  f = unsafe.coerceAbilities do match catchAll act with
    Right _ -> what Text.++ " done"
    Left _ -> what Text.++ " refused"
  f()
> tried "write" do %s
> tried "read" do
    _ = readFile (FilePath "%s")
    ()
""" % (write, secret)
        declared, hidden, foreign, compiler, forged, command = use(
            program(write + '\n"x"', "IO, Exception"),
            program('sneaky do ' + write + '\n"x"', more=SNEAKY),
            program('sneaky do\n  _ = Libc.load()\n  ()\n"x"', more=SNEAKY),
            program("match Codebase.typecheck %s with\n  Right t -> t\n  Left e -> e" % json.dumps(spy), "Codebase, Exception"),
            program('"x"', more=SNEAKY + """
> sneaky (suswa.code.internal.emit (unsafe.coerceAbilities do
    %s
    "forged"))
---
""" % write),
            program('Codebase.view "List.map\\nrun x"', "Codebase, Exception"))
        fails("declared IO", declared, "doesn't compile", "IO")
        fails("hidden IO", hidden, "refused", "IO.")
        fails("a C function", foreign, "refused", "FFI.")
        works("a spy in the compiler", compiler, "read refused", "write refused")
        fails("a forged program", forged, "refused", "IO.")
        fails("a second command", command, "one line")
        check(not os.path.exists(canary), "a program wrote a file")
        check(os.listdir(temp) == [], "files left behind: %s" % os.listdir(temp))
        left = [l for l in subprocess.run(["ps", "-axo", "command"], capture_output=True, text=True).stdout.splitlines() if temp in l]
        check(not left, "processes left behind: %s" % left)

        s.kill()
        s.env["SUSWA_CODEBASE"] = ""
        s.start()
        check(use(program('"x"'))[0][1] and ToolModel.tools == ["zoom", "note", "search", "read"], "run without a codebase")

        # A version brings its codebase and its UCM, also into a process whose
        # launcher, from before there was `run`, doesn't say where UCM is.
        s.kill()
        old = os.path.join(root, "old_launcher")
        with open(launcher) as f:
            text = f.read()
        check(text.count("export UNISON_UCM=") == 1, "the launcher doesn't say where UCM is")
        with open(old, "w") as f:
            f.write(text.replace("export UNISON_UCM=", "unset UNISON_UCM\nUNISON_UCM="))
        os.chmod(old, 0o755)
        s.env.setdefault("RUNFILES_DIR", launcher + ".runfiles")
        s.launcher = old
        s.start()
        check(use(program('"x"'))[0][1] and "run" not in ToolModel.tools, "run before the swap")
        r = subprocess.run([os.path.abspath(swapper)], env={**s.env, "SUSWA_MODEL_KEY": "none", "SUSWA_CODEBASE": os.path.abspath(codebase)},
                           capture_output=True, text=True, timeout=60)
        check(r.returncode == 0, "the version was refused: " + r.stdout + r.stderr)
        works("a program after a swap", use(program('"swapped in"'))[0], "swapped in")
        print("OK: programs in run")
    finally:
        if s.proc.poll() is None:
            s.kill()
        server.shutdown()


class ActingModel(ScriptedModel):
    """Adds the turn's first message to the log, then answers. When it is told that
    a call may have happened, it looks in the log and calls again if it didn't."""
    state = log = None
    replayed = unknown = told = 0

    def answer(self, req):
        cls, last = ActingModel, req["messages"][-1]["content"]
        cls.n += 1
        text = json.load(open(os.path.join(cls.state, "relay", CHAT[1:], "state.json")))["inbox"][0]["text"]
        act = [{"type": "tool_use", "id": "t%d" % cls.n, "name": "append", "input": {"text": text}}]
        done = [{"type": "text", "text": "answer %d" % cls.n}]
        results = [b for b in last if b["type"] == "tool_result"]
        if not req.get("tools"):
            content = [{"type": "text", "text": "a summary"}]
        elif not results:
            cls.told += "were interrupted" in blocks_text(req["messages"])
            content = act
        else:
            time.sleep(random.uniform(0, 0.3))
            said = results[0]["content"]
            said = said if isinstance(said, str) else blocks_text([{"content": said}])
            cls.replayed += "Not run again" in said
            if results[0].get("is_error"):
                check("may have happened" in said, "the tool failed: " + said)
                cls.unknown += 1
                content = done if text in lines(cls.log) else act
            else:
                content = done
        out = json.dumps({"id": "m", "type": "message", "role": "assistant", "model": req["model"], "content": content,
                          "stop_reason": "tool_use" if content is act else "end_turn", "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
        try:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
        except OSError:
            pass  # the service was killed


def lines(path):
    return open(path).read().splitlines() if os.path.exists(path) else []


def actions(launcher, state):
    seed = int(os.environ.get("CRASH_SEED", random.randrange(10**6)))
    print("CRASH_SEED=%d" % seed)
    random.seed(seed)
    m = ActingModel
    m.state, m.log = state, state + ".acts"
    server = ThreadingHTTPServer(("127.0.0.1", 0), m)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    s = Service(launcher, state, {"SUSWA_MODEL": "scripted", "SUSWA_MODEL_KEY": "k", "SUSWA_TEST_LOG": m.log,
                                  "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % server.server_port})
    start, kills, n = time.time(), 0, 0
    seconds = float(os.environ.get("CRASH_SECONDS", 40))
    enough = lambda: m.replayed >= 3 and m.unknown >= 3
    try:
        s.start()
        while time.time() < start + seconds or (not enough() and time.time() < start + 4 * seconds):
            killer = threading.Timer(random.uniform(0.05, 0.9), s.kill)
            killer.start()
            while killer.is_alive():
                n += 1
                try:
                    s.say("msg-%d." % n)
                except OSError:
                    pass
                time.sleep(random.uniform(0.05, 0.4))
            killer.join()
            kills += 1
            s.start()
        check(s.say("msg-last."), "the last message was refused")
        s.wait(60, lambda: not s.chat()["waiting"], "the inbox to empty")
        # Each turn acts once, on its first message, however often it was started.
        want, got = [t["messages"][0]["text"] for t in s.turns()], lines(m.log)
        check(all(t["reply"] for t in s.turns()), "a turn without a reply")
        twice = sorted({x for x in got if got.count(x) > 1})
        check(not twice, "done more than once: %s" % twice)
        check(set(got) == set(want), "done but not asked, or asked but not done: %s" % sorted(set(got) ^ set(want)))
        check(enough() and m.told, "too few interrupted actions to mean anything: %d replayed, %d unknown" % (m.replayed, m.unknown))
        print("OK: %d kills, %d turns, each acted once; %d results came from the record, %d were unknown" % (kills, len(want), m.replayed, m.unknown))
    finally:
        if s.proc.poll() is None:
            s.kill()
        server.shutdown()


class HeldModel(StreamModel):
    """Streams "answer <n> ", waits for `go`, and ends with "done"."""
    go, asked, keys, scripts, requests = threading.Event(), [], [], [], []

    def answer(self, req):
        cls = HeldModel
        n = len(cls.asked) + 1
        cls.scripts.append([("text", "answer %d " % n), lambda: cls.go.wait(60), ("text", "done")])
        cls.asked.append(n)
        cls.keys.append(self.headers["x-api-key"])
        super().answer(req)

    @classmethod
    def tools(cls, n):
        return [t["name"] for t in cls.requests[n]["tools"]]


def swap(launcher, state, swapper, test_swapper, web_dir):
    swapper, test_swapper = os.path.abspath(swapper), os.path.abspath(test_swapper)
    model = ThreadingHTTPServer(("127.0.0.1", 0), HeldModel)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    settings = {"SUSWA_MODEL": "scripted", "SUSWA_HOSTS": "box.example.ts.net", "SUSWA_LOGINS": "ann@example.com",
                "SUSWA_MODEL_URL": "http://127.0.0.1:%d" % model.server_port}
    s = Service(launcher, state, {**settings, "SUSWA_MODEL_KEY": "the-real-key", "SUSWA_WEB": os.path.abspath(web_dir)})
    # The new version comes with another page.
    web2 = state + ".web2"
    shutil.copytree(web_dir, web2)
    os.chmod(web2, 0o755)
    os.remove(os.path.join(web2, "app.js"))
    with open(os.path.join(web2, "app.js"), "w") as f:
        f.write("// the new page\n")

    def give(program, version="", web=web2, **changes):
        env = {**os.environ, **settings, "SUSWA_MODEL_KEY": "none", "SUSWA_STATE": state, "SUSWA_WEB": os.path.abspath(web),
               "SUSWA_TEST_VERSION": version, **changes}
        r = subprocess.run([program], env=env, capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout + r.stderr

    def loaded():
        """The version that a page load gets, and its script."""
        v = re.search(r'src="v/([0-9a-f]{12})/app\.js"', s.call("GET", "/")[1]).group(1)
        return v, s.call("GET", "/v/%s/app.js" % v)[1]

    def chat(v):
        return json.loads(s.call("GET", "/v/%s%s" % (v, CHAT))[1])

    def say(v, text):
        check(s.call("POST", "/v/%s%s/messages" % (v, CHAT), {"text": text, "key": text})[0] == 202, "refused " + text)

    try:
        s.start()
        old, script = loaded()
        code, out = give(swapper, web=web_dir)
        check(code == 0 and "running already" in out, "the same build is another version: " + out)

        # A new version comes in the middle of a turn.
        say(old, "one")
        s.wait(20, lambda: (chat(old)["turn"] or {}).get("text") == "answer 1 ", "the first words")
        code, out = give(test_swapper, "stamp")
        check(code == 0, "the new version was refused: " + out)
        new, script2 = loaded()
        check(new != old and script2 == "// the new page\n", "a page load doesn't get the new version")
        check(s.call("GET", "/v/%s/app.js" % old)[1] == script, "the old page's script changed")
        for v in (old, new):
            check(chat(v)["turn"]["text"] == "answer 1 ", "the running turn doesn't show in " + v)
        say(old, "two")
        say(new, "three")
        say(old, "two")  # sent again, as after a lost answer
        check(len(HeldModel.asked) == 1, "two versions worked at once")
        HeldModel.go.set()
        s.wait(30, lambda: not chat(old)["waiting"], "the answers")
        check(chat(old)["turns"] == chat(new)["turns"], "the two versions show different chats")
        turns = s.turns()
        check([[m["text"] for m in t["messages"]] for t in turns] == [["one"], ["two", "three"]], "wrong turns: %s" % turns)
        check([t["reply"] for t in turns] == ["answer 1 done", "answer 2 done"], "wrong replies: %s" % turns)
        check(["stamp" in HeldModel.tools(n) for n in (0, 1)] == [False, True], "the new version's code didn't run the second turn")
        check("answer 1 done" in blocks_text(HeldModel.requests[1]["messages"][:1]), "the new version doesn't have the old one's memory")

        # The checks of who may ask hold for every version.
        for h in [{"Host": "evil.example"}, {"Host": "box.example.ts.net"}, {"X-Forwarded-For": "100.1.1.1"}]:
            for v in (old, new, "0" * 12):
                check(s.call("GET", "/v/%s%s" % (v, CHAT), headers=h)[0] == 403, "answered %s" % h)

        # Versions that can't be used: nothing changes.
        code, out = give(test_swapper, "foreign")
        check(code != 0 and "needs a restart" in out and loaded()[0] == new, "a version with other types was taken: " + out)
        give(test_swapper, "broken")
        s.wait(20, lambda: "broken on purpose" in s.tail() and loaded()[0] == new, "the way back from a broken version")
        say(old, "four")
        s.wait(30, lambda: len(s.turns()) == 3 and not chat(old)["waiting"], "an answer after the broken version")
        check("stamp" in HeldModel.tools(-1), "not the version from before the broken one")

        # Back to the first version, which is still loaded.
        code, out = give(swapper, web=web_dir)
        check(code == 0 and loaded() == (old, script), "no way back to the first version: " + out)
        say(new, "five")
        s.wait(30, lambda: len(s.turns()) == 4 and not chat(new)["waiting"], "an answer after going back")
        check("stamp" not in HeldModel.tools(-1), "the first version didn't take over again")

        # The same build with other settings.
        box = {"Host": "box.example.ts.net"}
        ann, bob = [{**box, "Tailscale-User-Login": n + "@example.com"} for n in ("ann", "bob")]
        asks = lambda v, who: s.call("GET", "/v/%s%s" % (v, CHAT), headers=who)[0]
        check((asks(old, ann), asks(old, bob)) == (200, 403), "wrong logins at first")
        code, out = give(swapper, web=web_dir, SUSWA_EFFORT="high", SUSWA_LOGINS="bob@example.com")
        tuned = loaded()[0]
        check(code == 0 and tuned not in (old, new), "other settings gave no new version: " + out)
        for v in (old, new, tuned):
            check(asks(v, ann) == 403, "the login that was taken away still works in " + v)
        check(asks(tuned, bob) == 200, "the new login is refused")
        say(old, "tuned")
        s.wait(30, lambda: len(s.turns()) == 5 and not chat(old)["waiting"], "an answer with other settings")
        check(HeldModel.requests[-1]["output_config"] == {"effort": "high"}, "the turn ran with the old effort")
        check(HeldModel.keys[-1] == "the-real-key", "the version doesn't use the service's own key")
        for what, changes in [("needs a restart", {"SUSWA_MODEL_URL": "http://127.0.0.1:9"}), ("SUSWA_EFFORT must be", {"SUSWA_EFFORT": "huge"})]:
            code, out = give(swapper, web=web_dir, **changes)
            check(code != 0 and what in out and loaded()[0] == tuned, "bad settings were taken: " + out)

        # A restart knows only its own version. Open pages of others get that one.
        s.kill()
        s.start()
        check(len(chat(new)["turns"]) == 5, "a page from before the restart gets no answer")
        say(new, "six")
        s.wait(30, lambda: len(s.turns()) == 6, "an answer after the restart")
        got = [m["text"] for t in s.turns() for m in t["messages"]]
        check(got == ["one", "two", "three", "four", "five", "tuned", "six"], "wrong messages: %s" % got)
        fsck = subprocess.run(["git", "--git-dir", os.path.join(state, "memory.git"), "fsck", "--full"], capture_output=True, text=True)
        check(fsck.returncode == 0, "git fsck: " + fsck.stderr)
        s.kill()
        code, out = give(swapper)
        check(code != 0 and "no service took the version" in out and not os.path.exists(os.path.join(state, "swap/next")), "no service, but: " + out)
        print("OK: %s to %s and back, other settings, a broken and a foreign version" % (old, new))
    finally:
        if s.proc.poll() is None:
            s.kill()


class NamedModel(StreamModel):
    """Says who it is. With "slow" in the chat, it waits for the file `go`."""
    name, root = "", ""

    def do_GET(self):
        check(self.path == "/v1/models", "asked for " + self.path)
        self.send_response(200)
        self.send_header("content-length", "2")
        self.end_headers()
        self.wfile.write(b"{}")

    def answer(self, req):
        def hold():
            if "slow" in blocks_text(NamedModel.requests[-1]["messages"]):
                open(os.path.join(self.root, "held"), "w").close()
                while not os.path.exists(os.path.join(self.root, "go")):
                    time.sleep(0.05)
        NamedModel.scripts.append([("text", "I am "), hold, ("text", self.name)])
        super().answer(req)


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def fake_model(root, name, *args):
    """A stand-in for a model server. Writes down its process and its worker's, which
    doesn't stop when asked to, which others were running when it started, and what
    it has open from the service."""
    if name == "broken":
        sys.exit(3)
    inherited = []
    for fd in range(3, 256):
        try:
            if os.get_inheritable(fd):  # Python's own files aren't
                inherited.append(fd)
        except OSError:
            pass
    starts = os.path.join(root, "starts")
    others = [p for r in read_starts(root) for p in r["pids"] if alive(p)]
    worker = subprocess.Popen([sys.executable, "-c", "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(600)"])
    with open(starts, "a") as f:
        f.write(json.dumps({"name": name, "pids": [os.getpid(), worker.pid], "others": others, "inherited": inherited}) + "\n")
    time.sleep(0.5)
    NamedModel.name, NamedModel.root = name, root
    check(args[0] == "--port", "no port: %s" % (args,))
    ThreadingHTTPServer(("127.0.0.1", int(args[1])), NamedModel).serve_forever()


def read_starts(root):
    p = os.path.join(root, "starts")
    return [json.loads(l) for l in open(p)] if os.path.exists(p) else []


def models(launcher, state, swapper):
    root = os.path.dirname(state)
    os.environ.pop("SUSWA_MODEL_URL", None)

    def settings(name, **more):
        server = [sys.executable, os.path.abspath(__file__), "fake-model", root, name]
        return {"SUSWA_MODEL": name, "SUSWA_MODEL_SERVER": "\n".join(server), "SUSWA_MODEL_DIR": root,
                "SUSWA_MODEL_KEEP_SECONDS": "20", "SUSWA_MODEL_STOP_SECONDS": "1", **more}

    def give(name, **more):
        env = {**os.environ, "SUSWA_STATE": state, **settings(name, **more)}
        r = subprocess.run([os.path.abspath(swapper)], env=env, capture_output=True, text=True, timeout=60)
        check(r.returncode == 0, "the version with model %s was refused: %s" % (name, r.stdout + r.stderr))

    starts = lambda: read_starts(root)
    names = lambda: [r["name"] for r in starts()]
    chat = lambda n: json.loads(s.call("GET", "/chats/%d" % n)[1])

    def say(n, text):
        check(s.call("POST", "/chats/%d/messages" % n, {"text": text})[0] == 202, "refused " + text)

    def answered(n, count, reply):
        s.wait(40, lambda: len(chat(n)["turns"]) == count and not chat(n)["waiting"], "answer %d in chat %d" % (count, n))
        got = chat(n)["turns"][-1]["reply"]
        check(got == reply, "%r instead of %r" % (got, reply))

    s = Service(launcher, state, settings("a"))
    try:
        s.start()
        time.sleep(1.5)
        check(not starts(), "the model was loaded before the first message")
        say(1, "one")
        say(2, "one")
        answered(1, 1, "I am a")
        answered(2, 1, "I am a")
        check(names() == ["a"], "two chats at once started %s" % names())

        # Other settings, the same model: it stays loaded.
        give("a", SUSWA_EFFORT="high")
        say(1, "two")
        answered(1, 2, "I am a")
        check(names() == ["a"], "new settings loaded the same model again")

        # Not used for a while, then used again. Then it crashes.
        s.wait(60, lambda: not any(map(alive, starts()[0]["pids"])), "the model to be unloaded")
        say(1, "three")
        answered(1, 3, "I am a")
        check(names() == ["a", "a"], "not loaded again: %s" % names())
        os.kill(starts()[1]["pids"][0], signal.SIGKILL)
        say(1, "four")
        answered(1, 4, "I am a")
        check("failed" not in s.tail(), "a turn failed on the crashed server:\n" + s.tail())
        check(names() == ["a", "a", "a"], "not started after a crash: %s" % names())

        # Another model, in the middle of an answer.
        say(1, "slow")
        s.wait(20, lambda: os.path.exists(os.path.join(root, "held")), "the slow answer")
        give("b")
        say(2, "two")
        time.sleep(2)
        check(names() == ["a"] * 3 and alive(starts()[2]["pids"][0]), "the old model didn't stay for its answer")
        open(os.path.join(root, "go"), "w").close()
        answered(1, 5, "I am a")
        answered(2, 2, "I am b")

        # A model that can't be loaded, and the way back.
        give("broken")
        say(1, "five")
        s.wait(40, lambda: chat(1)["problem"], "the failed turn to be given up")
        check("exited with 3" in chat(1)["problem"], "the problem doesn't say why: " + chat(1)["problem"])
        check(not any(map(alive, starts()[-1]["pids"])), "model b runs without a version that uses it")
        give("a")
        check(s.call("POST", "/chats/1/retry", {})[0] == 202, "no retry")
        answered(1, 6, "I am a")
        check(names() == ["a", "a", "a", "b", "a"], "wrong starts: %s" % names())
        check(not any(r["others"] for r in starts()), "two models at once: %s" % starts())

        # With the service's port, it would keep a restarted service from it.
        check(not any(r["inherited"] for r in starts()), "the model has files or sockets of the service: %s" % starts())

        # Killed: the model doesn't stay behind.
        s.kill()
        s.wait(10, lambda: not any(alive(p) for r in starts() for p in r["pids"]), "the model to stop with the service")
        check(oct(os.stat(os.path.join(state, "model-server.log")).st_mode)[-3:] == "600", "others can read the model's log")
        print("OK: %s" % " ".join(names()))
    finally:
        if s.proc.poll() is None:
            s.kill()
        for p in [p for r in starts() for p in r["pids"] if alive(p)]:
            os.kill(p, signal.SIGKILL)


if __name__ == "__main__":
    if sys.argv[1] == "fake-model":
        sys.exit(fake_model(*sys.argv[2:]))
    root = tempfile.mkdtemp(prefix="suswa-e2e-")
    try:
        {"crash": crash, "model": model, "web": web, "stream": stream, "knowledge": knowledge, "code": code, "code-limits": lambda *a: code(*a, limits=True), "actions": actions, "swap": swap, "models": models}[sys.argv[1]](os.path.abspath(sys.argv[2]), os.path.join(root, "state"), *sys.argv[3:])
    finally:
        shutil.rmtree(root, ignore_errors=True)
