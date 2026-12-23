---
type: Spec
title: "Worker and relay protocol"
description: "The HTTP contract between the Cloudflare Worker and the program that runs turns."
tags: [worker, relay]
---

# Phase 4G contract: Worker ⇄ harness

Part of the hosted shape; the [local service](CONTRACT-4L.md) uses no Worker.
The Worker was designed for a Grok Bot routine running turns through MCP tools,
hence the `GROK_WEBHOOK_*` names. Its client now is the
[harness](CONTRACT-4A.md). This repository has no MCP server for the turn
protocol; `suswa.mcp` is a generic library with a demo.

The Unison types are in `suswa.relay`: `ChatId`, `TurnId`, `InMessage`, `Turn`,
`JobKey`, `JobSpec`, `JobStatus` and the ability `Relay`.

## Parts

| Part | Where | Namespace |
|---|---|---|
| Worker (TypeScript) | `worker/` | |
| HTTP `MemStore` handler, local cache, HTTP `Relay` handler, fake Worker | `suswa.testing.worker` (the fake) | `suswa.remote` |
| Turn protocol (`begin`, `zoom`, `note`, `reply`, summary folding) | | `suswa.turn` |

The harness runs the turn protocol over the remote `MemStore` and `Relay`
handlers.

## Flow

1. An interface POSTs a message to `/chat/<id>/messages`. The Worker runs the
   content filter and gives the message to the chat's Durable Object, which
   numbers it (`updateId`) and adds it to the inbox. A message with a `key` seen
   before is dropped.
2. If the chat has no open turn, the DO opens one with every inbox message,
   POSTs the webhook (body below) and sets an alarm.
3. The harness calls `turn.begin`. It reads the open turn (`GET /chat/<id>/turn`),
   appends the messages whose `updateId` is above the last one recorded in the
   agent's head commit, folds in finished summaries, commits, and returns the
   full view: memory plus this turn's messages. The webhook body is too small
   to carry memory, so `begin` is where memory enters the turn.
4. The model uses `zoom` and `note` as needed, and ends with `reply`. That
   appends the reply leaf, commits, builds the next view, posts summary jobs,
   and closes the turn. The interface reads the reply from
   `GET /chat/<id>/replies`.
5. If the turn's inbox gained messages meanwhile, the DO opens the next turn
   right away.

## Auth

- Every route except `/health`: `Authorization: Bearer <SUSWA_TOKEN>`.
  Anything else gets 401.
- The Worker calls the webhook with `Authorization: Bearer <GROK_WEBHOOK_KEY>`
  at `GROK_WEBHOOK_URL`. All three are Worker secrets.

## Object store: `/mem`

Objects travel as git's loose-object bytes **before** zlib:
`"<type> <size>\0<content>"` (`suswa.git.Object.encode`). An object's ID is
the lowercase hex SHA-1 of exactly these bytes. Objects live in R2 under
`objects/<id>`. Refs live in one Durable Object, `refs`.

| Request | Response |
|---|---|
| `GET /mem/object/<id>` | 200 with the bytes, `application/octet-stream`; 404 if absent |
| `PUT /mem/object/<id>` with the bytes | 200 `{"id":"<id>"}`; 400 if SHA-1 of the body ≠ `<id>`. Idempotent |
| `POST /mem/objects` with framed records (below) | 200 `{"ids":["<id>",...]}` in order; 400 if any record fails to parse, nothing stored then |
| `POST /mem/objects/get` with JSON `{"ids":["<id>",...]}` (at most 256) | 200 framed records in the same order; a missing object is a record of length `0xFFFFFFFF` with no bytes |
| `GET /mem/ref?name=<url-encoded ref name>` | 200 `{"id":"<id>"}`; 404 if absent |
| `POST /mem/cas` with JSON `{"name":"refs/...","expected":"<id>"\|null,"new":"<id>"}` | 200 `{"ok":true}`; 409 `{"ok":false,"current":"<id>"\|null}` on mismatch; 422 `{"ok":false,"missing":"<id>"}` if `new` is not in R2 |
| `GET /mem/refs?prefix=<url-encoded prefix>` | 200 `{"refs":{"<name>":"<id>",...}}` |

A framed record is a 4-byte big-endian length followed by that many bytes.
Ref names must start with `refs/` and contain no `..`, no control characters
and no spaces; anything else gets 400. The `refs` DO makes the compare-and-set
atomic, and since it refuses a `new` that isn't stored, a ref only ever points
at stored objects. That is what makes a sleep mid-run safe.

## Chats and turns: `/chat`

One Durable Object per chat, named `chat:<chatId>`. It stores the inbox, the
open turn (`turnId`, its messages, attempt count, opened-at), and the last
`view` text with its `head` commit.

`InMessage` as JSON: `{"updateId":N,"from":"<display name>","date":N,"text":"..."}`.
The interface gives `from` and `text`; the DO assigns `updateId`, which grows
with every message of the chat, and `date` (Unix seconds).

Any interface uses the same two routes. It posts messages and reads replies; the
Worker knows nothing else about it.

| Request | Response |
|---|---|
| `POST /chat/<chatId>/messages` with JSON `{"from":"...","text":"...","key":"..."}` (`key` optional, at most 200 characters) | 200 `{"accepted":true}`; `{"accepted":false}` if the key was seen in the last 7 days or the filter dropped the message; 400 on an empty `from` or `text` |
| `GET /chat/<chatId>/replies?after=<seq>` | 200 `{"replies":[{"seq":N,"turnId":"...","date":N,"text":"..."},...]}`, oldest first, at most 100, with `seq` above `after` (default 0). Replies are kept for at least 7 days |
| `GET /chat/<chatId>/turn` | 200 `{"turnId":"...","messages":[InMessage,...]}`; 404 if no turn is open |
| `POST /chat/<chatId>/turns/<turnId>/close` with JSON `{"reply":"..."\|null,"view":"...","head":"<id>"}` | 200 `{"closed":true,"nextTurn":bool}`; 200 `{"closed":false}` if that turn is not open (already closed or unknown) |

Closing is idempotent, so the client retries a 5xx reply a few times, then
gives up.

On close, the DO:
- keeps `reply`, if there is one, under the next `seq`;
- stores `view` and `head`;
- removes the turn's messages from the inbox and clears the turn;
- opens the next turn if the inbox is not empty.

`chatId` in paths is a decimal integer that the interface picks; it may be negative.

### The webhook body

```json
{"turnId":"...","chat":-1001234,"head":"<agent head commit id>"|null,"attempt":1,
 "truncated":false,"messages":[{"from":"...","text":"..."},...]}
```

The Grok Bot saw only about the first 4000 characters of the body. So the body
carries no memory, and its serialized JSON is at most
`WEBHOOK_BODY_CHARS` (default 3500).
- `messages` is a preview, oldest first, with just `from` and `text`.
- The Worker shortens the texts, newest message first and down to 200
  characters each, then drops the oldest messages, until the body fits.
- `truncated` is `true` if anything was shortened or dropped.

The full messages and the memory come from `begin`, which reads them from the
Worker and the store. The harness takes only `chat` and `turnId` from the body.

### Timeouts

The alarm fires `TURN_TIMEOUT_SECONDS` after a turn opens (default 900), or
`WEBHOOK_RETRY_SECONDS` (default 60) after a webhook POST that didn't return
200. The DO then clears the turn and keeps its messages in the inbox. If
`attempt < MAX_ATTEMPTS` (default 3), it opens a new turn with the same
messages, a new `turnId` and `attempt + 1`. Otherwise it waits for the next
message.
Repeats are harmless: `begin` skips any `updateId` already appended.

## Summaries: `/jobs`

`JobSpec` as JSON: `{"key":"<hex>","compactor":"<hex>","model":"@cf/...","system":"...","prompt":"..."}`.
The key is the lowercase hex SHA-256 of
`compactor ‖ 0x00 ‖ system ‖ 0x00 ‖ prompt` (UTF-8). The Worker checks it and
rejects a mismatched job.

| Request | Response |
|---|---|
| `POST /jobs` with JSON `{"jobs":[JobSpec,...]}` | 202 `{"queued":N}`, where N counts keys queued now: new ones, plus `failed` ones, which are re-queued; `pending` and `done` keys are skipped; 400 on a bad key or a model not in `SUMMARY_MODELS` |
| `POST /jobs/status` with JSON `{"keys":["<hex>",...]}` (at most 1000) | 200 `{"results":[{"key":"..","status":"done"\|"pending"\|"failed"\|"unknown","text":"..","error":".."},...]}` in order |

The `compactor` part of the key is the hex text, as UTF-8, not the decoded ID bytes.

The Worker records `jobs/<key>` in R2 as pending, then queues the key on the
Queue `agentmem-jobs`. The consumer runs
`env.AI.run(model, {messages:[{role:"system",content:system},{role:"user",content:prompt}], max_tokens: SUMMARY_MAX_TOKENS})`
and writes `{"status":"done","text":...,"model":...,"finishedAt":...}`, or
`failed` with the error after the Queue's retries. `SUMMARY_MODELS` is a
comma-separated allowlist var.

## Other

- `GET /health` returns 200 `{"ok":true}` without auth.
- Content filter: `src/filter.ts` exports
  `allowMessage(env, message): Promise<boolean>`. The default allows
  everything. The existing sensitive-content classifier plugs in here, and a
  blocked message is dropped silently.
- Every request body is at most 1 MB, including object PUTs and framed batches, and the Worker returns 413 above that. Clients split batches to stay under it, so an object can't exceed 1 MB. Ref names are at most 1000 characters.
