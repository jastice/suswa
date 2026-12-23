"""Scripted fake of the Anthropic Messages API for the harness end-to-end test.

Each turn: the first call (no tool_result in the last user message) answers with a
thinking block plus a `note` tool call; the next call answers with a `reply`
tool call. Every request body is appended to the file named by the first argument (API key
header masked). Prints its port on the first line of stdout.
Usage: fake_anthropic.py <requests.jsonl>
"""
import json, os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = sys.argv[1]
turn = {"n": 0}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        body["_headers"] = {k.lower(): ("<set>" if k.lower() == "x-api-key" else v)
                            for k, v in self.headers.items()}
        with open(LOG, "a") as f: f.write(json.dumps(body) + "\n")
        last = body["messages"][-1]["content"]
        has_result = isinstance(last, list) and any(b.get("type") == "tool_result" for b in last)
        if not has_result:
            turn["n"] += 1
            content = [
                {"type": "thinking", "thinking": "", "signature": "sig-%d" % turn["n"]},
                {"type": "tool_use", "id": "tu_note_%d" % turn["n"], "name": "note",
                 "input": {"text": "fact from turn %d: Ann likes tea" % turn["n"]}},
            ]
            stop = "tool_use"
        else:
            content = [{"type": "tool_use", "id": "tu_reply_%d" % turn["n"], "name": "reply",
                        "input": {"text": "Hello Ann, reply %d" % turn["n"]}}]
            stop = "tool_use"
        out = json.dumps({"id": "msg", "type": "message", "role": "assistant", "model": body["model"],
                          "content": content, "stop_reason": stop,
                          "usage": {"input_tokens": 100, "output_tokens": 10,
                                    "cache_read_input_tokens": 50, "cache_creation_input_tokens": 5}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

s = ThreadingHTTPServer(("127.0.0.1", 0), H)
print(s.server_address[1], flush=True)
s.serve_forever()
