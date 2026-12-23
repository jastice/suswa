#!/usr/bin/env bash
# End-to-end check of the compiled harness against the fake Worker and a fake
# Anthropic API, all on this machine: two turns of one chat, each a `note`
# (with a thinking block) then a `reply`. Builds //:harness.
#   usage: fake/e2e-harness.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
cd "$repo"
bazel build //:harness 2>&1 | tail -1
harness=$(bazel info bazel-bin 2>/dev/null)/harness
state=$(mktemp -d); logs=$(mktemp -d); reqs=$logs/requests.jsonl
pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null || true; pkill -f "harness.runfiles/_main/harness.uc" 2>/dev/null || true; }
trap cleanup EXIT

python3 -I "$repo/fake/fake_worker.py" --port 0 --token tok > "$logs/worker.out" 2>&1 & pids+=($!)
python3 -I "$here/fake_anthropic.py" "$reqs" > "$logs/anthropic.out" 2>&1 & pids+=($!)
for _ in $(seq 50); do [ -s "$logs/worker.out" ] && [ -s "$logs/anthropic.out" ] && break; sleep 0.1; done
wp=$(head -1 "$logs/worker.out"); ap=$(head -1 "$logs/anthropic.out")
W=http://127.0.0.1:$wp
hp=$(python3 -c "import socket; s=socket.socket(); s.bind((\"127.0.0.1\",0)); print(s.getsockname()[1])")
SUSWA_URL=$W SUSWA_TOKEN=tok ANTHROPIC_API_KEY=sk-fake ANTHROPIC_BASE_URL=http://127.0.0.1:$ap/ \
HARNESS_WEBHOOK_KEY=hook HARNESS_PORT=$hp SUSWA_STATE=$state \
  "$harness" > "$logs/harness.out" 2>&1 & pids+=($!)
H=http://127.0.0.1:$hp
for _ in $(seq 100); do curl -fs $H/health >/dev/null 2>&1 && break; sleep 0.2; done
echo "health: $(curl -s $H/health)"
echo "bad key: $(curl -s -o /dev/null -w '%{http_code}' -X POST $H/turn -H 'Authorization: Bearer nope' -d '{"chat":-100,"turnId":"x"}')"

turn() {  # $1 updateId, $2 text
  local t
  t=$(curl -s -X POST $W/_test/turn -d "{\"chat\":-100,\"messages\":[{\"updateId\":$1,\"messageId\":$1,\"from\":\"Ann\",\"date\":$((1700000000+$1)),\"text\":\"$2\"}]}" \
      | python3 -c 'import json,sys; print(json.load(sys.stdin)["turnId"])')
  local body r
  body=$(printf '{"turnId":"%s","chat":-100,"head":null,"attempt":1,"truncated":false,"messages":[]}' "$t")
  r=$(curl -s -X POST $H/turn -H 'Authorization: Bearer hook' -d "$body")
  echo "turn $1 opened: $t; webhook: $r"
  for _ in $(seq 150); do
    n=$(curl -s $W/_test/replies | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["replies"]))')
    [ "$n" -ge "$1" ] && break; sleep 0.2
  done
}
turn 1 "hi there"
turn 2 "what do I like?"
echo "replies: $(curl -s $W/_test/replies | python3 -c 'import json,sys; print([r["text"] for r in json.load(sys.stdin)["replies"]])')"
echo "chat after: $(curl -s $W/_test/chat/-100 | python3 -c 'import json,sys; d=json.load(sys.stdin); print("turn open:", d["turn"] is not None, "| inbox:", len(d["inbox"]), "| head set:", bool(d["head"]))')"
echo "--- harness log"; cat "$logs/harness.out"
echo "--- requests"
python3 - "$reqs" <<'EOF'
import json, sys
reqs = [json.loads(l) for l in open(sys.argv[1])]
print("calls:", len(reqs))
for i, r in enumerate(reqs):
    h = r["_headers"]
    last = r["messages"][-1]["content"]
    kinds = [[b.get("type") for b in (m["content"] if isinstance(m["content"], list) else [{"type": "str"}])] for m in r["messages"]]
    print(i, "model", r["model"], "version", h.get("anthropic-version"), "key", h.get("x-api-key"),
          "| roles", [m["role"] for m in r["messages"]], "| blocks", kinds)
# thinking echoed back verbatim in call 2 of each turn
for i in (1, 3):
    asst = [m for m in reqs[i]["messages"] if m["role"] == "assistant"][-1]["content"]
    print("call", i, "assistant echo:", [b for b in asst if b["type"] == "thinking"])
first2 = reqs[2]["messages"][0]["content"]
text = first2 if isinstance(first2, str) else " ".join(b.get("text", "") for b in first2)
print("turn 2 begin text mentions turn-1 note:", "Ann likes tea" in text, "| turn-1 reply:", "reply 1" in text)
print("cache_control on system:", "cache_control" in json.dumps(reqs[0]["system"]))
assert len(reqs) == 4, "expected 4 model calls"
assert all(r["_headers"].get("anthropic-version") == "2026-10-21" for r in reqs), "api version"
for i in (1, 3):
    asst = [m for m in reqs[i]["messages"] if m["role"] == "assistant"][-1]["content"]
    want = {"type": "thinking", "thinking": "", "signature": "sig-%d" % ((i + 1) // 2)}
    assert asst[0] == want, "thinking block not echoed verbatim"
assert "Ann likes tea" in text and "reply 1" in text, "turn 2 does not see turn 1's memory"
assert "cache_control" in json.dumps(reqs[0]["system"]), "no cache_control on system"
EOF
r=$(curl -s $W/_test/replies | python3 -c 'import json,sys; print("|".join(r["text"] for r in json.load(sys.stdin)["replies"]))')
[ "$r" = "Hello Ann, reply 1|Hello Ann, reply 2" ] || { echo "FAIL: replies were [$r]"; exit 1; }
echo "OK"
