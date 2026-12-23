# suswa Worker (Phase 4G)

The Worker, its bucket and its queue keep the project's old name, agentmem. Its
token secret is now `SUSWA_TOKEN`; a Worker deployed before the rename needs it
set again.

Part of the hosted shape of suswa, not of the
[local service](../docs/CONTRACT-4L.md). One Cloudflare Worker between the chat
interfaces, R2 and the [harness](../docs/CONTRACT-4A.md). The exact HTTP contract is
[CONTRACT-4G](../docs/CONTRACT-4G.md); this Worker keeps no memory logic. The
`GROK_WEBHOOK_*` secrets point at the harness.

- `/mem`: git-object store in R2 (`objects/<sha1>`), refs with compare-and-set in the `RefStore` Durable Object.
- `/chat`: post a message (content filter -> per-chat Durable Object `ChatRoom` -> turn webhook to the harness), read the replies, read and close the open turn.
- `/jobs`: summary jobs in, results out; a Queue consumer runs Workers AI.

## Setup

```sh
npm install
npx wrangler login

# resources (names are in wrangler.toml)
npx wrangler r2 bucket create agentmem-mem
npx wrangler queues create agentmem-jobs

# secrets: each command prompts for the value
npx wrangler secret put SUSWA_TOKEN            # bearer token for every route but /health
npx wrangler secret put GROK_WEBHOOK_URL          # the harness's /turn URL
npx wrangler secret put GROK_WEBHOOK_KEY          # the harness's HARNESS_WEBHOOK_KEY

npx wrangler deploy
```

Vars (`TURN_TIMEOUT_SECONDS`, `MAX_ATTEMPTS` (default 3), `WEBHOOK_RETRY_SECONDS` (default 60), `WEBHOOK_BODY_CHARS` (default 3500), `SUMMARY_MODELS`,
`SUMMARY_MAX_TOKENS`) are in `wrangler.toml`. `max_retries = 3` on the queue
consumer must match `QUEUE_MAX_RETRIES` in `src/jobs.ts`.

The webhook body is `{turnId, chat, head, attempt, truncated, messages:[{from, text}]}`
with no memory, and at most `WEBHOOK_BODY_CHARS` characters of JSON: the Worker
shortens message texts (newest first, to at least 200 characters), then drops the
oldest messages, and sets `truncated`. The harness fetches the full turn from
`GET /chat/<id>/turn`.

## Local run and tests

```sh
cp .dev.vars.example .dev.vars   # fill in placeholders; never commit .dev.vars
npx wrangler dev                 # Workers AI is always remote, even locally
npx tsc --noEmit
npx vitest run                   # miniflare; AI and outbound fetch are mocked
```

## Filter

`src/filter.ts` exports `allowMessage(env, message)`. It allows everything now;
the existing sensitive-content classifier goes there. A blocked message is
dropped silently (the sender still gets 200).

## One curl per route

```sh
H="Authorization: Bearer $SUSWA_TOKEN"; W=http://localhost:8787
ID=$(printf 'blob 5\0hello' | shasum | cut -d' ' -f1)

curl $W/health
curl -X POST $W/chat/-100/messages -H "$H" -d '{"from":"A","text":"hi"}'
curl "$W/chat/-100/replies?after=0" -H "$H"
printf 'blob 5\0hello' | curl -X PUT $W/mem/object/$ID -H "$H" --data-binary @-
curl $W/mem/object/$ID -H "$H"
# framed batch: 4-byte big-endian length, then the bytes
curl -X POST $W/mem/objects -H "$H" --data-binary @frames.bin
curl -X POST $W/mem/objects/get -H "$H" -d "{\"ids\":[\"$ID\"]}" --output frames.out
curl "$W/mem/ref?name=refs/agents/a" -H "$H"
curl -X POST $W/mem/cas -H "$H" -d "{\"name\":\"refs/agents/a\",\"expected\":null,\"new\":\"$ID\"}"
curl "$W/mem/refs?prefix=refs/agents/" -H "$H"
curl $W/chat/-100/turn -H "$H"
curl -X POST $W/chat/-100/turns/<turnId>/close -H "$H" -d "{\"reply\":\"hello\",\"view\":\"...\",\"head\":\"$ID\"}"
curl -X POST $W/jobs -H "$H" -d '{"jobs":[{"key":"<sha256 hex>","compactor":"<hex>","model":"@cf/meta/llama-3.1-8b-instruct","system":"...","prompt":"..."}]}'
curl -X POST $W/jobs/status -H "$H" -d '{"keys":["<sha256 hex>"]}'
```
