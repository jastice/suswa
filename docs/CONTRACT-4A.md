---
type: Spec
title: "Harness on a host"
description: "The webhook harness: model handler, turn loop, server and wiring."
tags: [harness, anthropic]
---

# Phase 4A contract: the VPS harness (option A)

The shared types are in `suswa.model`: `Role`, `Block`, `Message`, `ToolSpec`,
`Request`, `StopReason`, `Usage`, `Response` and the ability `Model`. The
Worker side is the one of `CONTRACT-4G.md`.

## Parts

| Part | Namespace |
|---|---|
| Anthropic `Model` handler | `suswa.model.anthropic` |
| Turn loop | `suswa.harness.loop` |
| Webhook server and per-chat dispatch | `suswa.harness.server` |
| Wiring: config, handlers, `suswa.harness.main` | `suswa.harness` |

The first three don't reference each other's code. They meet only through the
shared types and the signatures below.

## Parts

| Part | UCM branch | Namespace |
|---|---|---|
| Anthropic `Model` handler | `suswa/p4a-model` | `suswa.model.anthropic` |
| Turn loop | `suswa/p4a-loop` | `suswa.harness.loop` |
| Webhook server and per-chat dispatch | `suswa/p4a-server` | `suswa.harness.server` |
| Wiring: config, handlers, `suswa.harness.main` | orchestrator, after merging | `suswa.harness` |

None of the three parts references another's code. They meet only through
the types on `main` and the signatures below.

## Flow

1. The Worker's chat Durable Object opens a turn and POSTs the webhook
   (`CONTRACT-4G.md`, "The routine webhook body") to `GROK_WEBHOOK_URL` with
   `Authorization: Bearer <GROK_WEBHOOK_KEY>`. The names are from the Grok
   route. The URL now points at the host's Cloudflare Tunnel, which forwards
   to the harness on `127.0.0.1`.
2. The server checks the key, answers 200 at once, and hands
   `(chat, turnId)` to the dispatcher. The Worker counts anything other than
   a 200 as a failed delivery and retries after `WEBHOOK_RETRY_SECONDS`.
3. The dispatcher runs the turn handler on its own thread. It runs at most
   one handler per chat at a time, and folds webhooks that arrive meanwhile
   into one rerun.
4. The turn handler is the loop, under the `Model`, `MemStore` and `Relay`
   handlers: `begin`, then model calls with tools, until `reply` closes the
   turn and the Worker sends the reply to Telegram.

## Turn loop: `suswa.harness.loop`

```unison
type suswa.harness.loop.LoopConfig =
  { instructions : Text, maxRounds : Nat, maxTokens : Nat, replyTool : Boolean }
  -- replyTool false (the local service): no `reply` tool, the answer is plain text

type suswa.harness.loop.TurnOutcome
  = NoTurn
  | AlreadyAnswered TurnId
  | Replied TurnId ObjectId Nat model.Usage   -- agent head after reply, rounds used, summed usage

suswa.harness.loop.LoopConfig.default : LoopConfig
suswa.harness.loop.runTurn :
  LoopConfig -> TurnConfig -> ChatId ->{MemStore, Relay, Model, Exception} TurnOutcome
```

- `begin cfg chat`. `NoOpenTurn` gives `NoTurn`, and `Answered t _ _` gives
  `AlreadyAnswered t`. `Began t _ _ memory` starts the conversation with one
  `User` message, `memoryBlocks memory`: the view's prompt blocks, then one
  `TextBlock` with the missing messages and the footer. The loop uses `t`,
  the turn the Worker has open now, for `note` and `reply`. The webhook's
  `turnId` is only for logging.
- The `Request`'s `system` is `instructions`: how to read the memory text, and
  that the answer must go through the `reply` tool. The memory's own system
  prompt is already inside the memory blocks. `tools` holds exactly three
  tools:
  - `zoom {"id": "<40 hex>"}` calls `turn.zoom cfg chat id`, and the result
    text is the tool result.
  - `note {"text": "..."}` calls `turn.note cfg chat (Some t) text`, and the
    tool result is `noted <object id>`.
  - `reply {"text": "..."}` calls `turn.reply cfg chat (Some t) text`. It ends
    the turn, and later tool calls in the same response are not run.
- A tool that raises, an unknown tool or a malformed input becomes a
  `ToolResult` with `isError = true` and the failure message. The loop
  continues.
- One round is one `complete` call. The loop appends the assistant message,
  then one `User` message holding the results of every tool call in that
  response, in order.
- If the model stops without calling `reply` and its text blocks aren't
  empty, that text is the reply: the model forgot the tool. If the text is
  empty, the loop asks it to call `reply`. That happens each time, bounded
  by `maxRounds`, and the nudge is appended to the last `User` message so
  roles still alternate. Tool calls after `reply` get no results, because
  the turn is over.
- A failure of `turn.reply` itself (the Worker refusing the close, say)
  propagates; it is not a tool result, so the model can't post twice. The
  Worker's retry then gets `Answered` from `begin`, which closes the turn with
  the recorded reply. A blank `reply` text is an error result.
- A `MaxTokens` response is never sent as a reply, and its tool calls are not
  run: each gets an error result, "not run: cut off", and the model is asked
  for a shorter answer that ends in `reply`. `StopOther` (a refusal, say) is
  treated like `EndTurn`. Nudges and cut-off rounds count toward `maxRounds`.
- After `maxRounds` (default 12) without a reply, raise. The turn stays open,
  and the Worker's alarm retries it later (at most `MAX_ATTEMPTS`).
- Tests use a scripted fake `Model` handler, plus `suswa.turn.testing`'s
  `FakeRelay` and in-memory store.

## Anthropic handler: `suswa.model.anthropic`

```unison
type suswa.model.anthropic.Config =
  { apiKey : Text, model : Text, baseUrl : Text, maxAttempts : Nat }

suswa.model.anthropic.Config.default : Text -> Config   -- api key; claude-sonnet-5-5, https://api.anthropic.com, 4
suswa.model.anthropic.encodeRequest : Config -> model.Request -> Json
suswa.model.anthropic.decodeResponse : Json -> Either Text model.Response
suswa.model.anthropic.run : Config -> '{g, Model} a ->{g, IO, Exception} a
```

- The Messages API: `POST <baseUrl>/v1/messages` with headers `x-api-key`,
  `anthropic-version: 2023-06-01` and `content-type: application/json`.
  Before writing code, load the `claude-api` skill for the current request
  and response format, and follow it.
- Prompt caching: `cache_control: {"type": "ephemeral", "ttl": "1h"}` on the
  system block and on every `CachedText` block, and `{"type": "ephemeral"}`
  (5 minutes) on the last block of the last message, so each round of a turn
  reuses the rounds before it. The loop sends the memory view as one block per
  prompt block, `CachedText` where the view has a breakpoint, and the per-turn
  footer last (`suswa.harness.loop.internal.memoryBlocks`), so the next
  turn reuses the view too. Over the API's 4 breakpoints, the earliest are
  dropped (`capBreakpoints`).
- Retries: 429, 500, 502, 503, 529 and connection failures, with exponential
  backoff from 1 s, and `retry-after` honoured when present, up to
  `maxAttempts` in all. Any other non-200 raises at once with the status and
  the error body (truncated to 1000 characters). The API key never appears in
  a message.
- No streaming: `@unison/http` buffers the whole body.
- Tests: pure round trips on canned JSON (a text answer, a tool use, an
  error body, unknown block types skipped). An `io.test` smoke test runs only
  when `ANTHROPIC_API_KEY` is set, and otherwise passes with a note.

## Server: `suswa.harness.server`

```unison
type suswa.harness.server.Config = { host : Text, port : Nat, webhookKey : Text }

suswa.harness.server.serve :
  suswa.harness.server.Config
  -> (ChatId -> TurnId ->{IO, Exception} ())
  ->{IO, Exception, Threads} ()
```

Use `@unison/http`'s server (`lib.unison_http_16_1_0.server`, `Config.serve` over `Routes`).

| Request | Response |
|---|---|
| `POST /turn`, `Authorization: Bearer <webhookKey>`, webhook body | 200 `{"accepted":true}`, then dispatch `(ChatId chat, TurnId turnId)` |
| same, wrong or missing key | 401, nothing dispatched |
| same, a body without an integer `chat` and a text `turnId` | 400 |
| same, a body over 64 KiB (after the key check) | 413 |
| `GET /health` | 200 `{"ok":true}`, no auth |
| anything else | 404 |

- Compare the key in constant time.
- The dispatcher runs at most one handler per chat. A webhook for a chat
  that is running sets a "run again" flag, and the handler runs once more
  when the current run ends. Different chats run in parallel.
- A handler failure is logged to stderr with the chat and turn, and never
  stops the server.
- The default host is `127.0.0.1`, because only the Tunnel connects.
- Tests: the dispatcher's serialisation and rerun folding, without HTTP. An
  `io.test` starts the server on a free port and checks 200 with dispatch,
  401, 400, health and 404 with `@unison/http`'s client.

## Wiring

`suswa.harness.main` reads its settings from the environment, which
systemd loads from `/etc/agentmem/agentmem.env`:

| Variable | Use |
|---|---|
| `SUSWA_URL`, `SUSWA_TOKEN` | `remote.Config.load` |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_BASE_URL` (both optional) | `anthropic.Config` |
| `HARNESS_WEBHOOK_KEY` | the server's key; the Worker's `GROK_WEBHOOK_KEY` |
| `HARNESS_PORT` (default 8787) | the server's port |
| `SUSWA_STATE` | state; each chat's object cache is `<SUSWA_STATE>/cache/<chat>` |
| `HARNESS_TURN_TIMEOUT_SECONDS` (default 840) | a turn's time limit, below the Worker's 900 s |

The turn handler, `handleTurn : Settings -> ChatId -> TurnId ->{IO, Exception} ()`,
runs `runCached` over `runRelay` over `anthropic.run` over
`loop.runTurn LoopConfig.default TurnConfig.default chat` under the turn
timeout. There is one `remote.Cache` per chat, because a shared one fails when
two chats' turns `put` the same new object at once. `suswa.model.Block`
gained `Opaque Json`, a raw provider block such as a thinking block, which is
passed back verbatim. Tool results over 20000 characters are cut, and
`LoopConfig.default.maxTokens` is 8192, because thinking counts toward it.
`fake/e2e-harness.sh` runs the compiled harness end to end
against fakes. It logs the
outcome, rounds and usage. Later, not in 4A: the shell tool (as
`agentmem-tools`) and delegating to Grok routines.
