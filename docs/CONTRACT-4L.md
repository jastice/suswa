---
type: Spec
title: "Local service"
description: "The chat service on one machine: configuration, storage, models and its web page."
tags: [local, service]
---

# Phase 4L contract: the local service

`suswa.local.main` (`//:local_service`) is a chat service on one
machine, and the way suswa runs: HTTP on `127.0.0.1`, a local model, memory in a
git repository, and turns and summary jobs in files. The model is called through
an OpenAI or Anthropic style API (`SUSWA_MODEL_API`); both model files here use
the OpenAI one. The turn protocol (`suswa.turn`) and the loop
(`suswa.harness.loop`) are shared with the [hosted harness](CONTRACT-4A.md).
To have it start at login, see [launchd](#launchd).

`bazel run //:serve` is all it takes, with `muse-inference` installed: it
downloads the pinned model if needed and starts the service with the web page,
the settings in `local/model.env` and the state in `~/.local/state/suswa`.
Environment variables win over these.

Settings of this machine go in `service.env` in the state directory, one
`SUSWA_NAME=value` per line. They win over `local/model.env`. For Tailscale:

```
SUSWA_HOSTS=<machine>.<tailnet>.ts.net
```

and once, `tailscale serve --bg 8790`, which stays set across restarts. Then add a
passkey for each device (see [Signing in](#signing-in)).

While the service runs, `run.sh` keeps the Mac awake with `caffeinate -s`, also
with the lid closed. That holds on power only: on battery the Mac sleeps as
usual, and nothing answers until it wakes.

## launchd

`local/launchd.sh install` (or `install serve_nano`) makes the service a launchd
agent, `local.suswa`: it starts at login and again after a crash, with its output
in `~/.local/state/suswa/service.log`. `local/launchd.sh uninstall` removes it.
Stop a service that was started by hand first, since both want port 8790.

- `install` builds the service and copies its runfiles tree to
  `~/.local/share/suswa/service`, which the agent runs. So it needs neither Bazel
  nor the checkout, and a later build changes nothing until you deploy it.
  `muse-inference`, git and Obsidian are still the machine's own.
- launchd doesn't pass on your shell's environment. Put settings in
  `service.env`.
- To restart it: `launchctl kickstart -k gui/$(id -u)/local.suswa`.
- `local/launchd.sh update` deploys a new build without a restart: it puts the
  build in place of the installed copy and swaps it into the running service (see
  [New versions](#new-versions)), with the agent's settings, not your shell's. If
  the service doesn't take it, the old copy stays. A build with another UCM, or
  one that the service refuses, needs `install`.
- `local/launchd.sh rollback` restarts the service with the copy from before the
  last `update`, for a build that swapped in but doesn't work. `install` drops
  that copy.
- The UCM runtime is in `~/.local/share/suswa/ucm`, and each copy has a link to it, so
  that the running program keeps its path. Permissions of macOS depend on that.
- `local/launchd.sh access` shows how to let the service read the whole disk (see
  [Full Disk Access](#full-disk-access)).
- `bazel run //:swap` also works, but only until the next restart, and the version
  it loads uses files in Bazel's directories.

## New versions

`bazel run //:swap` builds the service and loads it into the one
that is running (`suswa.local.swap`), with the settings and the model that a
restart would have now. The process, its port and the pages that are open stay.
`:swap_nano` does the same with Mistral 5 Nano.

- **Pages.** `GET /` always gives the page of the current version. Its files are
  named `/v/<id>/app.js` and so on, and its requests go to `/v/<id>/...` too, so
  a page stays with the version it was loaded from. A version that isn't loaded,
  as after a restart, and a path without the prefix get the current one.
  The browser may keep a file that comes from the version it names, with what it
  compiled of it. Every other answer has `Cache-Control: no-store`.
- **Turns.** One version at a time runs turns and summary jobs, because the
  memory repository has one writer. The one before finishes the turn or job it
  is at and closes the repository, then the new one opens it. Pages of both show
  the text of a running turn and can send messages all the time.
- **Settings.** They are part of a version, as a Unison value
  (`suswa.local.Settings`). `:swap` takes them from the same places as `:serve`:
  the environment, `<state>/service.env` and the model's env file. The state
  directory, the port and the key stay those of the process, and the key is never
  in the file that is handed over.
- **Access.** The current version decides who may use the service, also for the
  pages of older ones. What it refuses, it answers itself, so one can sign in on
  an old page too.
- **Model.** If the new version uses the same model server (command and files),
  the loaded one stays. If not, the old one is stopped after the last turn that
  uses it, and the new one is started for the first turn that needs it. So there
  is never more than one model in memory, and that turn waits for the loading.
- **What is handed over.** `:swap` writes `<state>/swap/next`: the page, a
  `swap.Program`, and the code of all it uses except the runtime's builtins. The
  service looks for it once a second, loads it (`Code.cache_`, `Value.load`) and
  answers in `<state>/swap/result`. Whoever can write there can run code in the
  service. No HTTP request can load a version.
- **ID.** 12 digits of a hash of the code, the settings and the page. The same
  ones have the same ID, and handing them over again changes nothing. (The first
  `:swap` after `:serve` has another ID even if nothing changed, because the
  model's files are in another directory. The model stays loaded.) An older
  version that is still loaded can be made the current one again by handing it
  over.
- **Refused.** `Value.load` doesn't check types. So the service compares the
  hashes in `swap.contract`: the types that versions share, and what reads and
  writes the files of the relay that an older version still uses. If one
  differs, the version is refused and needs a restart.
- **Failed.** If a version fails to start, it is refused. If it can't do its work
  later, it is dropped, the log says so, and the one before takes over again.
- **What needs a restart:** another port, state directory or key, a model at
  another `SUSWA_MODEL_URL` (the process has no key for it), UCM's runtime, and
  what `swap.contract` covers.
- Versions are unloaded only by a restart, which starts with the build that
  `:serve` runs. So a swap doesn't outlast the process.

## Settings

| Variable | Default | |
|---|---|---|
| `SUSWA_STATE` | required | state directory |
| `SUSWA_MODEL` | required | model ID on the server |
| `SUSWA_MODEL_KEY` | required, unless the service starts the model server | sent as `x-api-key`, or as a bearer token with `openai`; never logged |
| `SUSWA_MODEL_URL` | `http://127.0.0.1:8086` | a model server that runs. With it the service starts none |
| `SUSWA_MODEL_SERVER` | none | the program that serves the model and its arguments, one per line. `run.sh` and `swap.sh` set this one and the next two |
| `SUSWA_MODEL_DIR` | `.` | the directory to start it in |
| `SUSWA_MODEL_STAMP` | empty | size and time of its files, so that a changed file is noticed |
| `SUSWA_MODEL_KEEP_SECONDS` | 1800 | after how long without a request it is stopped |
| `SUSWA_MODEL_STOP_SECONDS` | 15 | how long it may take to stop before it is killed |
| `SUSWA_MODEL_API` | `anthropic` | `anthropic` (`/v1/messages`) or `openai` (`/v1/chat/completions`, `suswa.model.openai`) |
| `SUSWA_SAMPLING` | none | with `openai`: `name=number` pairs sent in each request, separated by spaces. Without it `muse-inference` decodes greedily |
| `SUSWA_MODEL_BUILD` | empty | precision and revision of the weights; part of the compactor ID |
| `SUSWA_EFFORT` | `medium` | how much the model thinks, for replies and summaries: `low`, `medium`, `high`, `xhigh`, or `default` for the model's own. Part of the compactor ID, so changing it makes new summaries |
| `SUSWA_IMAGES` | `no` | `yes` if the model can see images. Otherwise the service takes none |
| `SUSWA_PORT` | 8790 | |
| `SUSWA_HOSTS` | none | further `Host` values to answer, comma-separated (the Tailscale name). From there one has to sign in |
| `SUSWA_WEB` | none | directory with the page's files, read once at the start; without it there is only the JSON API |
| `SUSWA_USER` | `User` | sender name of the messages, and the name of the first account |
| `SUSWA_TURN_TIMEOUT_SECONDS` | 1800 | limit for one attempt at a turn, not counting the time that its programs run |
| `SUSWA_VAULTS` | none | names of the Obsidian vaults the agent may search and read, comma-separated, the default one first. Without it there are no knowledge tools |
| `SUSWA_OBSIDIAN` | `/usr/local/bin/obsidian` | Obsidian's command line program |
| `SUSWA_OBSIDIAN_START` | `/usr/bin/open`, `-g`, `-b`, `md.obsidian` | the command that starts Obsidian if it doesn't run, one line for the program and for each argument |
| `SUSWA_OBSIDIAN_LIST` | `~/Library/Application Support/obsidian/obsidian.json` | Obsidian's own file with its vaults and their folders, for the notes that a person opens |
| `SUSWA_SEARCH` | none; `keenable,exa` in the env files | the search engines the agent may use, in the order in which they are asked (see [Web](#web)). `none` or unset: no access to the web |
| `SUSWA_KEENABLE_KEY`, `SUSWA_EXA_KEY` | none | an engine's API key. Without it the engine's free access without an account is used |
| `SUSWA_KEENABLE_MONTHLY`, `SUSWA_EXA_MONTHLY` | 100000, 1000 | the most requests in a month with the key. Raise it to allow requests that cost money |
| `SUSWA_KEENABLE_URL`, `SUSWA_EXA_URL` | the engine's own | another address for an engine. It gets the key too |
| `SUSWA_BROWSER` | none; Chrome in the env files | the program of the Chrome that the agent may read pages with (see [Browser](#browser)). `none`, unset or not there: no browser |
| `SUSWA_FILES` | `no`; `yes` in the env files | whether the agent may search and read the files on this Mac (see [Files](#files-on-this-mac)). macOS only |
| `SUSWA_CHANGES` | `no`; `yes` in the env files | whether its programs may also change files (see [Changes to files](#changes-to-files)). Only with `SUSWA_FILES=yes` |
| `SUSWA_FULL_ACCESS` | `no`; `ask` in the env files | with `ask`, its programs may start other programs and use `IO`, if the person allows each of them (see [Full access](#full-access)) |
| `SUSWA_CODEBASE` | none | the codebase that the agent's programs are compiled against, a `unison.sqlite3`. `run.sh` and `swap.sh` set it to this build's. Without it, or if it's empty, there is no `run` tool |
| `UNISON_UCM` | set by the launcher | the UCM that Bazel pins and ships with the build. It compiles the programs. Nothing on the machine's `PATH` is used |

## The model

| Command | Settings | Model |
|---|---|---|
| `bazel run //:serve` | `local/model.env` | Muse Glimmer 1.5 with images, in `muse-inference`, which must be installed |
| `bazel run //:serve_nano` | `local/nano.env` | Mistral 5 Nano with images, in ds4 |

`_MODELS` in `BUILD.bazel` says for each env file which program serves the model.
The service starts and stops that program itself (`suswa.local.ModelServer`):

- The first call to the model starts the server and waits until the model is
  loaded. Opening the page doesn't. If loading fails, the turn fails and is tried
  again like any other. A server that crashed is started again.
- After `SUSWA_MODEL_KEEP_SECONDS` without a request (1800 in both files, also the
  default) the server is stopped, which frees its memory. Glimmer's prompt cache
  goes with it, so the next message reads its conversation again. ds4 keeps its
  cache on disk.
- The server stops with the service, also if that is killed: it runs under a
  shell script that stops it, and every process it started, when the pipe from the
  service closes. Its output is in `<state>/model-server.log`,
  from the last start only.
- With `SUSWA_MODEL_URL` set, the service uses that server and none is started.

## Files

```
<state>/memory.git                       GitStore, created with git init --bare
<state>/relay/chats/<chat>/state.json    {last, inbox, open: {turnId, size, attempts}, problem, sent}
<state>/relay/chats/<chat>/turns/<turn>.json   {turnId, messages, reasoning, reply, head, closedAt}
<state>/relay/chats/<chat>/prompts/<turn>.json {at, model, system, tools, messages, images}
<state>/relay/jobs/{pending,done,failed}/<key>.json
<state>/relay/images/<SHA-256>.{png,jpg}
<state>/auth/accounts/<ID>.json          {name, chats, createdAt}
<state>/auth/passkeys/<SHA-256>.json     {id, key, account, host, label, createdAt}
<state>/auth/invites/<SHA-256>.json      {account, label, until}
<state>/auth/sessions/<SHA-256>.json     {account, passkey, until}
<state>/auth/challenges/<until>-<random>.json
```

Each file is written as `<name>.tmp`, synced, renamed, and its directory synced.
One lock per process serialises changes. The repository's writer lock keeps a
second service out of the same state directory. Ref locks that a killed service
left in the repository are removed at the start.

## Rules

- A message gets its 202 after it is on disk. Without an answer the client can't
  know whether it was stored, so it sends a `key` it made up and may send the
  message again: `sent` holds the last 200 keys, and a known key changes nothing.
- Message IDs and turn IDs come from one counter, `max(now in ms, last + 1)`. It
  never goes back, even if the relay files are lost and the repository is not:
  `begin` skips IDs it has already recorded.
- A turn holds the first `size` messages of the inbox. Later ones wait for the
  next turn, which opens when this one closes.
- Closing writes the turn's file, then the state. A crash in between leaves the
  turn open with its reply recorded in memory. `begin` then closes it with that
  same reply.
- Each start of a turn is counted on disk first. After three, the turn is given
  up: `problem` says why, and its messages stay in the inbox until the next
  message or a `retry` opens a turn with them.
  A turn whose file was already written is closed instead, since it was answered.
- At start, the service runs every turn that is still open.
- Summary jobs run one at a time and only start while no turn runs. A job for
  another model than the configured one fails. A failed job is queued again by
  the next `begin` that needs it.
- The time limit is checked at each model call, which gets what is left of it.
  `Threads.timeout` around a turn would not stop it.

## Prompts

Before each model call of a turn, `Service.keepPrompt` writes the request to
`prompts/<turn>.json`, for the page to show. A request repeats the one before and
adds to it, so only the last one is kept.

- When the model has called tools, the request is written again with these calls
  at its end, before they run. So the page can show a program while it runs.
- It is the loop's request, before it is turned into one of the two APIs.
  Pictures are only named, in `images`.
- The first message has one block per entry of the memory view, so the service can
  tell the memory's lines and this turn's messages apart by an entry's first line.
- If the file can't be written, that is logged and the turn goes on.
- Summary jobs aren't kept here; their files have their prompts.
- Nothing deletes these files. Each holds the whole view (at most 128 KiB) and
  what the tools returned in the turn.

## Memory

The chat is a binary tree. Its leaves are the messages, and every message and every
node has one line of at most 512 bytes. The view is a list of these lines, and then
this turn's messages in full. The design and the prompts are those of
[Unii](https://github.com/VictorTaelin/uniichat), adapted.

- A line is `<id>|<text>`. The ID is the first 12 hex digits of the message's or
  node's hash. `zoom` takes it, or the whole hash, and answers with the two lines
  under it, or with the message.
- A message that fits is its own line. For a longer one the model writes the line,
  and until then the view has the message in full. Two lines that fit in one are
  joined without the model.
- For a merge the model gets the two lines, and as detail the finest lines under
  them that fit in 8 KiB. It gets nothing from outside the node, because the line is
  stored under the node's hash and is good for every chat that has it.
- If a line is too long, the model is told by how much and tries again. If it then
  cuts the line to under half of the limit, it is asked for more. After 5 tries the
  longest line that fits is kept, or the shortest if none does.
- Lines are added at the end, so the prompt cache holds. When the view would be over
  128,000 bytes, pairs are merged until it is at half. The most due come first: the
  age of a line, in messages, divided by how many messages it covers.
- After a summary job that succeeded, the service posts the jobs that its line made possible, so
  the tree is finished between turns.
- The model server keeps the last few prompts it read, and summary jobs would push the
  memory out. So after each turn and each job the service sends the next turn's request
  as far as it is known, with one token to write. While the memory is still kept this
  takes 0.1 to 0.3 seconds, and reading 90 KB anew takes 15 to 20. A turn that comes
  meanwhile waits for it. If it fails, that is logged and nothing else happens.

## Images

- An image is stored first, under its hash. A message then names it in a line
  `[image <SHA-256>.png]`, so messages, memory and summaries stay plain text.
- `Service.withImages` puts the images right after these lines in each request
  to the model, for turns and for summary jobs. It takes the newest 8 in the
  view, so a later question can still be about an earlier image. Of older ones
  the model sees only the line. `zoom` brings an old image back, because its
  result has the line in it.
- A line of the memory that stands for one message keeps the image's line, so
  the image stays attached to it. A summary job that merges lines gets their
  images, says in words what they showed, and its line names them no more.
- With `SUSWA_IMAGES=no` the lines stay text. So a chat with images still works
  after a change to a model that can't see.
- Nothing deletes images, also not one that was added and never sent.

## Tools

The model gets two tools: `zoom`, which opens a line of its memory, and `run`,
which runs a Unison program (see [Code](#code)). Everything else it can do is an
operation that a program calls, so it can combine several in one call. A new
capability is an ability for programs, not another tool.

Without a codebase, or on another system than macOS, there is no `run`. Then
the model gets `note`, `search`, `read`, `web_search`, `web_read`, `browser_read`, `files_search`, `files_list` and `files_read` as tools instead. They and the
programs' operations are the same code.

The loop has `zoom` and `note` of its own (`LoopConfig.noteTool` turns `note`
off). All other tools come through the ability `suswa.tools.Tools`, answered by `suswa.tools.run` from a list of
`suswa.tools.Tool`: what the model is told, a function from JSON to text, the
longest result, and the tool's effect.

- **`Reads`** changes nothing. `search` and `read` do that. `note` counts as
  such too, because it only writes to the agent's own memory.
- **`Acts`** changes something, so a call isn't repeated when its turn is started
  again. That is a call of `run` that declares an effect (see [Effects](#effects)), and
  `append` in the test service. The effect of a tool depends on the arguments of the call.

What is recorded, in `relay/chats/<chat>/actions/<turn ID>/<number>.json`:
`{tool, input, startedAt, endedAt, result}`. The file is on disk before the tool
runs, with no result, and is written again with it. If it can't be written, the
tool doesn't run and the attempt ends.

- **A new attempt** is told after its memory what earlier ones did. Its first
  call with the same tool and arguments as a recorded one isn't run: it gets the
  recorded result. If that isn't known, because the service was killed in
  between, the model gets an error that says it may have happened and to check.
  Calling once more runs it.
- **A turn that is given up** leaves its messages to the next one, which has
  another ID. So the actions of all turns since the last answered one count.
- **What this doesn't cover:** a new attempt that asks for the same thing in other
  words. It is told what was done, but nothing stops it.
- Nothing deletes these files. They are also the log of what the agent did.

## Knowledge

`suswa.knowledge.Knowledge` has two operations, `search` and `read`. The handler
is `suswa.knowledge.Obsidian.run`. With `SUSWA_VAULTS` set, programs are told of
it, or without `run` the model gets two tools; documents are named `vault:folder/Note.md`:

| Tool | Arguments | Result |
|---|---|---|
| `search` | `query`; optional `source` (a vault) and `limit` (8, at most 30) | for each note its ID, the page and section of its best passage, and about 400 characters of it |
| `read` | `id`; optional `page` (1) and `pages` (1, at most 30) | pages of at most 6000 characters |

- **Obsidian's own program does the work** ([its documentation](https://obsidian.md/cli)),
  so there is no index of ours. It must be turned on in Obsidian's settings. It
  only talks to the running app. Only `vaults`, `files`,
  `search` and `read` are called; it could also change notes.
- **Obsidian is started if it doesn't run**, in the background, when the model
  first searches or reads (`SUSWA_OBSIDIAN_START`).
- **A vault that isn't open gets opened, with a window on the Mac**, when the
  model first searches or reads it. Its answers are wrong until it is open, so
  the handler waits until `files total` gives a number, at most about 20 s.
- **Ranking.** Obsidian needs every word of a query to match and doesn't rank. So
  the handler searches each word by itself (at most 8, without common English and
  German ones), and adds up the words' weights per note: rare words count more,
  and twice if they are in the path. It reads the best 30 and adds the BM25 score of
  their best heading section. Words match inside other words, which suits German
  compounds.
- **Limits.** Pages read in one attempt at a turn have at most 600,000 characters
  together. After that `read` gives an error that tells the model to answer.
  The 20,000 character cut of other tool results doesn't apply to `read`.
- **What can't be read:** a vault that isn't listed, a file that isn't `.md`, a
  path with a part that starts with a dot (`..`, `.obsidian`, `.trash`), and a
  path whose real location, with symbolic links followed, is outside the vault
  or in such a folder. Search leaves these out too.
- The program exits with 0 after an error. The handler goes by the output.
- **A person reads notes on the page** (see [Notes](#notes)), through
  `Obsidian.whole`. It has the same rules about what can't be read, but it reads the
  files themselves (`SUSWA_OBSIDIAN_LIST` says where), because Obsidian's program would
  start Obsidian and open the vault's window over the page. `knowledge.text.linked`
  finds what a link in a note leads to.

## Web

`suswa.online.Web` gives programs the web, if `SUSWA_SEARCH` lists an engine.
Without `run`, the tools `web_search` and `web_read` do the same.

| Operation | Result |
|---|---|
| `Web.search : Text -> Nat -> Either Text [Found]` | the best pages for a query, at most 10 |
| `Web.read : Text -> Either Text Text` | a page as text, at most 100,000 characters |
| `Web.find : Text -> [Found]`, `Web.page : Text -> Text` | the same (8 pages), but a failure ends the program |

A `Found` has the same form whichever engine it is from: `url`, `title`, an
`excerpt` of at most about 1000 characters, and the day it was `published`, if known.

- **Two engines**, asked in the order of `SUSWA_SEARCH`:
  [Keenable](https://docs.keenable.ai) over its HTTP API, and
  [Exa](https://exa.ai/docs/reference/exa-mcp) through its MCP server, the only
  way to use it without a key. Neither needs an account.
- **The next engine is asked** when one can't answer or finds nothing. One that
  says it got too many requests is left alone for as long as it says, or 5
  minutes; one that takes no key or has no credit, for an hour; one that is broken
  or can't be reached, for a minute. A page that can't be read is no reason to
  leave an engine alone. The service's log says what went wrong, without the query.
- **It costs nothing unless you allow it.** Without a key there is no one to
  bill. With one, the service counts the requests of each calendar month (UTC) and
  stops at what is about free. When the limit is reached, the next engine is
  asked, not the same one without the key. Exa's limit is an estimate from its
  prices, and Keenable's billing month needn't be the calendar's. An account
  without credit or a card is the only sure limit.
- **State** is in `<state>/online`: `<engine>-<month>` has a byte for each
  request, and `<engine>.rest` the time until which an engine is left alone. With a
  key the name is `<engine>-key`.
- **Limits.** A turn has 60 requests, and one to an engine takes at most 30 s.
- **What others see.** Queries and addresses go to the engine that is asked, and
  Keenable says that it stores them. No other content is sent. The engines fetch
  the pages, not this machine, so a program can't reach the local network. But
  nothing stops a model that a page has misled from putting something private into
  a query or an address: it is only told not to.
- **Another engine** is an entry in `suswa.online.Engine.default` and
  `suswa.online.Engine.access`, and a function that makes an `Access` (a search
  and a read) like `suswa.online.Keenable.access`. Its variables have to be added to
  `Settings.variables` and, for the key and address,
  `Settings.processVariables`.

## Browser

`suswa.browser.Browser` lets programs read pages in a Chrome on this machine, if
`SUSWA_BROWSER` names one. Without `run`, the tool `browser_read` does the same.

| Operation | Result |
|---|---|
| `Browser.read : Text -> Either Text Text` | what a page shows, once its scripts have run: title, address, text and at most 200 links, 100,000 characters at most |
| `Browser.page : Text -> Text` | the same, but a failure ends the program |

It is for pages that `Web.read` can't read or gets without their content, for the local
network, and for files and folders on this machine (`file:///Users/...`). A page takes about 1 to 8 seconds.

- **Chrome** is started for the first page of a turn and stopped at its end. It has no
  window and an empty profile that is deleted with it, so there is no login, and
  cookies last for a turn. Nothing has to be installed besides Chrome: the service
  speaks the DevTools protocol itself (`suswa.browser.Tab`).
- **When a page is ready.** It has loaded everything and its text has kept its length
  for half a second. A page that never stops loading is taken when its text has been
  the same for 4 seconds, and any page after 15. Then it is scrolled to its end for as
  long as that brings more text, at most 8 times.
- **Limits.** A turn has 60 pages. A page that takes over 45 s is given up, and Chrome is
  stopped with it, since a script that never ends can't be stopped otherwise.
- **Only reading.** It doesn't click, type or accept cookies, and it downloads nothing.
  Opening an address can still change something where a server allows that.
- **Sites that want a person** often recognise it. Their page comes back as it is, and the
  model is told to say so.
- **What can be reached:** the web, the local network and every file that the service may
  read except keys and passwords ([Files](#files-on-this-mac)), but not the service itself. Only the agent can open a file: a page can't send it to one. The service trusts every program on this Mac
  ([Signing in](#signing-in)), so a page could otherwise have the agent open the chats.
  Chrome is told that `127.0.0.1` and `localhost` don't exist at the service's port. That holds for
  redirects, frames and scripts too, and under other names the service refuses the
  request or asks for a passkey.
- **What isn't prevented:** a page that misleads the model can have it open a file or
  another local address and put what it read there into an address on the web.

## Files on this Mac

`suswa.files.Files` lets programs search and read the files on this Mac, if `SUSWA_FILES`
is `yes`. Without `run`, the tools `files_search`,
`files_list` and `files_read` do the same. All of it only reads. For changes see
[below](#changes-to-files).

| Operation | Result |
|---|---|
| `Files.search : Optional Text -> Text -> Nat -> Either Text [File]` | the best files for some words, in a folder or the whole home folder |
| `Files.list : Text -> Text -> Nat -> Either Text [File]` | all that is in a folder, by a part of the name and the number of levels, whether it's in an index or not |
| `Files.read : Text -> Either Text Text` | a file as text, at most 400,000 characters, or what is in a folder, the newest first |
| `Files.find : Text -> [File]`, `Files.all : Text -> Text -> [File]`, `Files.text : Text -> Text` | the same (8 files, 100 levels), but a failure ends the program |

A `File` has its `path`, the day it was `changed`, its `size` and an `excerpt` of about 300
characters around the words. A path may start with `~`, or be a `file:` address.

- **Only what comes with macOS** is used, so there is nothing to install and no index of
  ours. Spotlight finds the files. A search takes 1 to 3 seconds.
- **Which files.** Each word must be in the name, or start a word of the text. If no file has
  all of them, those with all but one count. Spotlight knows the text of PDFs, Office
  documents and source code.
- **Ranking.** Spotlight doesn't rank. So words in the name count most, then words in the
  folders' names, then whether it's a document, then how new it is. What is in
  `node_modules`, `build` and the like comes last. A common word is in hundreds of
  thousands of files, so documents are asked for first and all files only if that gives
  fewer than 30.
- **Reading.** Text of any kind is read as it is, HTML too. PDFs go through PDFKit, with
  `[page 2]` before each page, since Spotlight's importer misses the text of many. Excel
  workbooks (`.xlsx`) are read from their XML, a line for each row with ` | ` between the
  cells (`suswa.files.xlsx`), because Spotlight's importer leaves out all numbers. Other
  Office, iWork and RTF documents go through these importers (`mdimport -t`), so the numbers
  in `.xls`, `.numbers` and `.ods` files are missing, and the text says so. Pictures and
  scanned PDFs have no text here.
- **What search leaves out:** hidden files and folders, which aren't in Spotlight's index,
  what the person excluded from it, and what apps keep in `~/Library` (not iCloud Drive and
  other cloud storage), unless the search is in a folder in there.
- **Lists** come from the disk itself (`suswa.files.walk`), so they have what search leaves
  out. The nearest come first. A name can have `*` and `?`. A list has at most 5000 entries
  and takes at most about 30 s. Files aren't opened, and symbolic links aren't followed. What
  is missing is said in the results: folders that can't be opened, and that a list was cut.
- **Keys and passwords** are never read (`suswa.files.secret`): `.ssh`, `.gnupg`, `.aws`,
  keychains, `.env` files, private keys, `credentials.json` and the like, shell histories,
  browsers' cookies and logins and so on, also through a symbolic link. A list names such a
  file or folder, but not what is in the folder. The same holds for `file:` addresses in the browser. It goes by
  names, so a password in an ordinary file isn't protected.
- **What isn't prevented:** as with the browser, text that misleads the model can have it
  read another file and put that into an address on the web. It is only told not to.
- **macOS asks** the person, once for each of Documents, Desktop, Downloads and iCloud Drive,
  whether `unison` may read it: that is the program that launchd's job runs. The question
  comes up on the Mac's screen with the first request that needs the folder. The
  answer can be changed in System Settings, Privacy & Security, Files & Folders. A service
  started in a terminal has the terminal's permissions.
- **Until the person answers,** a call waits at most 30 seconds, once in a turn. Spotlight
  leaves out what is in a folder that may not be read, without saying so. So a search has
  such folders at the end of its results, with "not searched" as the excerpt, and the
  model is told what that means. A list does the same.

### Full Disk Access

Without it, macOS keeps the service out of Mail, Messages, Safari, other apps' data and
backups, and asks for the folders above. `local/launchd.sh access` shows the list in System
Settings and the program to put there, `~/.local/share/suswa/ucm/unison/unison`. Then restart
the service. Only the person can do this, and undo it in the same place.

- **It stays** with `update`, `rollback` and `install`, as long as the UCM is the same. Another
  UCM version is another program for macOS, so it has to be added again.
- **The agent reads** only through `Files` and `Browser`, with the same rules
  for keys and passwords. It can't read databases, such as that of Messages: they aren't text.
- **More can leak.** A text that misleads the model can have it read private mail as well as
  any other file, and put that into an address on the web. To rule that out, set
  `SUSWA_SEARCH=none` and `SUSWA_BROWSER=none`.
- **Not only the agent gets it.** The programs that the service starts, such as Chrome and the
  model server, have the same access. And `unison` runs any program that it is given, so
  whatever runs as this user can start it and read as much.

## Changes to files

`suswa.files.Disk` lets programs change files, if `SUSWA_CHANGES` is `yes`. It has one operation,
`Disk.change : FileChange -> Either Text Text`, so each change is a value that says what it is.
There is a function for each kind, which ends the program if it fails:

| Function | What it does |
|---|---|
| `Disk.create path text` | a new text file |
| `Disk.replace path text` | new text for a text file. The old file goes to the Trash first |
| `Disk.append path text` | more text at the end of a text file |
| `Disk.folder path` | a new folder, with those above it |
| `Disk.copy from to`, `Disk.move from to` | a file or folder at another path |
| `Disk.trash path` | a file or folder to the Trash |

This is against accidents (`suswa.files.Disk.apply`):

- **Nothing is written over or deleted.** A new file, a copy and what is moved need a free path.
  What is replaced or removed is in the Trash of the Mac. `append` keeps no old version.
- **Only text is written to text files.** PDFs, Office documents and data are refused, and so is a
  text that `Files.text` cut off, since replacing the file with it would lose the rest.
- **What is left alone:** keys and passwords (`suswa.files.secret`), the service's own
  directories, and what the system runs by itself, such as `LaunchAgents`, `.zshrc` and git
  hooks, because writing there would be running programs. Whole disks, the home folder, and
  Documents, Library and the like can't be moved or trashed. It goes by names, so it isn't a
  guarantee.
- **The model gets a list** of what was changed at the end of the result, also if the program failed
  or was stopped.

## Code

`run` is the agent's default way to do work: it takes a few lines of Unison,
compiles them, runs them and returns the result (`suswa.code`). The system prompt
has a short guide to the language, the abilities and examples
(`suswa.code.instructions`), and a turn gets 24 model calls instead of 12.

**The source** is local definitions and at the end an expression
(`suswa.code.internal.asProgram`). A source with a `main` works too. The result can
have any type: a text is shown as it is, a list of texts with a line for each,
anything else as Unison writes it (`suswa.code.show`).

**What a program may do** is the type that its `main` must fit,
`'{Exception, Output, Memory, Knowledge, Web, Browser, Files, Codebase} a`, and also `Disk`, `Command` and `IO` if
the call declares them (see [Effects](#effects)). The service answers these
abilities, and it alone decides which there are. `Knowledge` is the one of the
section above, with the same limits, and `Knowledge.find` and
`Knowledge.document` put its operations together. `Web`, `Browser` and `Files` have
sections of their own ([Web](#web), [Browser](#browser), [Files](#files-on-this-mac)). The others are:

| Operation | Result |
|---|---|
| `Output.say : a -> ()` | shows a value besides the result, also if the program fails later |
| `Output.whole : Text -> ()` | shows a text that isn't cut where a long result is |
| `Output.earlier : Nat -> Optional Text` | the whole result of the turn's first program, second, and so on |
| `Memory.zoom : Text -> Either Text Text` | a line of the memory opened, as by the `zoom` tool |
| `Memory.lines : Text -> Either Text [(Text, Text)]` | the ID and text of each line under a line |
| `Memory.messages : Text -> [Text]` | all messages under a line, made from the two above |
| `Memory.note : Text -> ()` | a fact kept, as by the `note` tool |
| `Codebase.find : Text -> [Text]` | definitions in the code that the program is compiled against, by name, or by type if the query starts with `:`, at most 60 |
| `Codebase.view : Text -> Text` | the source of definitions |
| `Codebase.docs : Text -> Text` | the documentation of one |
| `Codebase.typecheck : Text -> Either Text Text` | the signatures in a source, or what is wrong with it |

**A new ability** needs its handler where the turn answers it (as in
`suswa.code.Memory.run`), a line for each operation in
`suswa.code.internal.perform`, its place in the types of a program, in
`suswa.code.internal.contract` and in `suswa.code.internal.abilities`, which the
model reads. It is not a new tool.

### Effects

A program that changes something says so: the call of `run` has `"effects": "Disk"` besides the
source. Without it, a program that uses `Disk` doesn't compile, and the error says what to
declare. Several have commas between them.

| Effect | What it allows | Approval |
|---|---|---|
| `Disk` | changes to files that can be undone (see [Changes to files](#changes-to-files)) | no |
| `Command` | starting other programs. `Process` means the same | each program |
| `IO` | all that Unison's base library can do | each program |

- **The declaration holds** also if a program hides from the types what it does
  (`unsafe.coerceAbilities`): then its first change or command ends it, and one that uses `IO` isn't loaded.
- **The page shows it** above the source of the program and while it runs.
- **It isn't repeated.** Such a call is one that `Acts` (see [Tools](#tools)), so a turn that is
  started again gets the recorded result.

### Full access

With `SUSWA_FULL_ACCESS=ask`, a program may declare `Command` or `IO`. It is compiled, and then it
waits until the person allows it on the page (`Allow`) or doesn't (`Stop`). Nothing of it is loaded
before that.

- **What they see** is the source as it was compiled, after any repair, with what its effects mean.
  Long lines wrap, and a source with invisible characters or ones that turn the text around is
  refused before.
- **An approval is for one program,** once. The next one asks again, also if it is the same.
- **If they don't allow it,** the model is told so, and to ask instead of trying another way.
- **Waiting has no end,** and it doesn't count for the turn's time. The messages after it wait too.
  A restart of the service starts the turn again, and then it asks again.
- **`Command`** (`suswa.code.Command`) has one operation, `Command.launch : Launch -> Either Text Ran`,
  with the functions `Command.text`, `Command.run` and `Command.shell`. Only the last one uses a
  shell. A command gets nothing on its input but what the program gives it, and the service's
  environment without its settings, which hold keys. It has no time limit. `Stop` ends it with all
  that it started and that is still in its process group. The result lists the commands with their
  exit codes.
- **`IO`** happens in the service's own process, in the program's thread. Nothing checks it: it can
  read keys, delete files, damage the agent's memory or end the service. `Stop` can cut it off in
  the middle, and doesn't end programs that it started.
- **What isn't prevented:** the person has to understand what they allow. And a program that was
  allowed can do what the page can, such as allowing later ones, since the service trusts every
  program on this Mac ([Signing in](#signing-in)).

### Stopping a program

A program has no time limit. The page shows that one runs: for how long, what it may change, what
is being done for it now, such as `Files.list ~/work`, and how many requests it made. The person
judges whether that is reasonable for what it is for, and can stop it with a button (`Stop`).

- **What stops it** is the end of its thread, which also ends a loop. A request that is being
  done is finished first, such as a page that loads or a folder that is copied.
- **The model is told** that the person stopped it, with what the program said until then.
- **The time doesn't count** for the limit of the turn. Until the program ends or is stopped, the turn
  and the messages after it wait.
- `suswa.code.Limits` can still limit the time and the requests, but the service sets neither.

**Mistakes from other languages.** A small model writes some Haskell or Python into
its Unison. If a source doesn't compile, it is tried again with what is known of
that rewritten (`suswa.code.repair.rewrite`): lambdas with a backslash, an
operator in front of its arguments, `==`, characters in single quotes and so on.
Then it is tried without the operators in `use` lines, because after `use Text ++`
lists can't be joined with `++`. A rewritten program still has to typecheck, and
its result starts with what was changed. A try takes about a second. `suswa.code.names`
has a few functions under the names that models expect, such as `List.concat`.
`bazel test //:local_programs_test` measures how well a real model does
([results](/PROGRAMS-BENCHMARK.md)).

Three steps, each with its own protection:

1. **Compiling** is a UCM session on a copy of the codebase
   (`suswa.code.internal.script`). It can't be trusted to only compile: UCM runs
   the watch expressions (`>`) in a source, and `unsafe.coerceAbilities` hides
   what one of them does from the types. So it runs in macOS's sandbox, without
   network, other programs, the keychain, files in home directories or writing
   outside its own temporary directory, and without the service's environment.
   After 30 s it and all it started are killed. That limit stays. `Codebase` uses the same
   sessions, about a second each.
2. **Loading** the compiled program into the service (`suswa.code.internal.load`)
   checks that each definition has the hash of its code (`Code.validateLinks`),
   and that nothing in it, however deep, is an operation of the runtime with side
   effects, C calls included (`Value.validateSandboxed`), unless it is a program with `IO`
   that the person allowed. Nothing of the program runs before that.
3. **Running** happens in a thread of its own (`suswa.code.execute`). It is killed
   when the person stops it (see [above](#stopping-a-program)). What it asks for is done in the
   turn's thread, so nothing is cut off in the middle. `Threads.timeout` can't stop a loop.

- **A program that doesn't compile** gives the model the compiler's errors and the
  signatures of the names on the lines they are about.
- **A long result** is cut at 20,000 characters, not counting what
  `Output.whole` shows, up to 200,000. The whole one is kept for the turn's later
  programs, in the service's memory only.
- **Not limited: memory.** A program that fills it takes the service down. The
  turn then counts as started, so after three times it is given up.
- **Loaded code stays** until the service restarts, a few KB for each program.
- **A swapped version** brings its own codebase and UCM, so `run` also works in a
  service that was started before there was one.
- **After another build** without a swap, the codebase in `SUSWA_CODEBASE` can be
  newer than the service. If the types that both use differ, a program is refused.
- **Only on macOS.** Without `sandbox-exec` the session doesn't start, and `run`
  fails.

## Signing in

On the Mac itself nobody has to sign in. From any other device one signs in with a
passkey, and there is nothing else: no password and no address to write to
(`suswa.local.auth`, `suswa.passkey`).

```sh
bazel run //:passkey -- add my phone   # prints a link: open it on the device within 10 minutes
bazel run //:passkey -- list
bazel run //:passkey -- remove <ID>    # also ends its sessions
```

- **Invitations** are the only way to add a passkey, and only a program on the Mac
  makes them. So who reaches the service first can't take it, and who lost all passkeys
  makes a new link. A link works once. Its token is after the `#`, which browsers don't send, so it is in
  no log.
- **Passkeys** belong to one host name, so one for the Tailscale name doesn't work
  under another. The device has to verify the person (`userVerification`). Which
  kind of device it is isn't asked. Keys are P-256 only, which all have.
- **A challenge** is good for 5 minutes and one answer. There are at most 1000 open
  ones, since anyone may ask for one.
- **Sessions** last 30 days. The cookie `__Host-suswa` has a random token, no
  script can read it, and it isn't sent for pages of other sites. The service keeps only its hash.
  A session ends early when it is signed out or its passkey is removed.
- **What is open to everyone** who reaches the service: the page's files, which have
  nothing private in them, and the five calls under `/auth`. All else gets 401.
- **"On the Mac itself"** means that the `Host` is the service's own address and there is no
  `Tailscale-User-Login` or `X-Forwarded-*` header. `tailscale serve` adds them.
  Another proxy on the Mac has to add one of them too, or its visitors count as local.
  Programs on the Mac are trusted, whoever's they are.
- **Accounts.** A passkey and a session belong to an account, and an account has a list of the
  chats that are its own. Other chats are 404 for it. There is one account so far, with
  chat 1. For more of them these are missing: a command that adds one, a page that shows
  another chat than 1, a sender name for each, and a decision about what they share:
  images (anyone signed in can see one if they know its hash), Obsidian's vaults and the model.
- `SUSWA_LOGINS`, the list of Tailscale logins from before, is no longer read.

## HTTP

| Request | Answer |
|---|---|
| `GET /health` | `{"ok":true}` |
| `GET /`, `/app.css`, `/app.js`, `/app.wasm`, `/favicon.svg` | the page; no other file is served |
| any of these paths after `/v/<id>` | the same, from that version (see New versions). The browser may keep the files, but not the page itself |
| `GET /images/<name>` | a stored image |
| `GET /chats/<number>` | `Read`: the chat with its last 50 turns |
| `GET /chats/<number>/after/<turnId>` | `Read`: the same, with only turns newer than that one |
| `GET /chats/<number>/prompts/<turnId>` | `Prompt`: what the model was given in that turn (see Prompts) |
| `GET /chats/<number>/steps/<turnId>` | `Steps`: only what the model did in that turn, from the same file |
| `GET /chats/<number>/memory/<id>` | `Zoom`: the lines under a line of the memory, or its message in full. The ID is the line's 12 digits or the whole hash. It only reads: the repository is opened without its lock, and missing summaries are not asked for |
| `POST /chats/<number>/messages` `{"key":.., "text":..}` | `Send`: answered once the message is on disk. `key` has 1 to 100 characters |
| `POST /chats/<number>/notes` `{"from":.., "note":..}` | `Note`: a note's ID and Markdown. `note` is its ID, or if `from` is the ID of a note, what a link in that one says |
| `POST /chats/<number>/retry` `{}` | `Retry`: starts a given-up turn again |
| `POST /chats/<number>/stop` `{"program":..}` | `Stop`: stops the program that runs, or doesn't allow the one that waits, if it still is the one with that `id` in the chat |
| `POST /chats/<number>/allow` `{"program":..}` | `Allow`: lets the program with that `id` run, if it waits for approval |
| `POST /images`, a PNG or JPEG file as `image/png` or `image/jpeg` | `Keep`: the image's name. At most 10 MB (413). 501 if the model can't see images |
| `POST /auth/challenge` `{}` | `Challenge`: something to sign |
| `POST /auth/sign-in` `{"id", "client", "device", "signature"}` | `SignIn`: sets the cookie. The fields are the browser's bytes in hexadecimal |
| `POST /auth/invited` `{"invite"}` | `Invited`: what it takes to make a passkey |
| `POST /auth/join` `{"invite", "client", "device"}` | `Join`: adds the passkey and sets the cookie |
| `POST /auth/sign-out` `{}` | `SignOut`: ends the session and deletes the cookie |

From `GET /chats/<number>` on, these are the calls of `suswa.web.Call`, a type that the page, the service and
the tests share. Each call has the type of its answer.

- **Answers** are serialized Unison values with the hash of `Call` (`Call.encode`). The
  hash covers the types of all answers. If it is another one than the page's, the
  page says that the service has a newer version and offers to reload.
- **Calls** are paths and JSON (`Call.request`, `Call.answer`), not values. A value can hold
  code, and `Value.load` doesn't check types (see Code), so the service must not
  load what anyone may send it.
- **Refusals** have an HTTP status and their reason as plain text. `Trouble.of` says
  what a status means for the page: 400, 413, 415 and 501 are final, 401 is that one has to sign in, 403 that
  the service won't have it from this device,
  404 is that there is no such thing, and after anything else it asks again.
- There is no JSON to read the chat with. A program in Unison does it with `Call`,
  as `suswa.local.e2e.Service.ask` does.

An unknown `Host` gets 403. A body not sent as `application/json` (or as an image to `/images`) gets 415, so a
page of another site can't post without a preflight, which gets no consent. A
`POST` with an `Origin` other than the service gets 403.

Who isn't on the Mac itself and hasn't signed in gets 401 (see [Signing in](#signing-in)).

## Streaming

- The service asks the model server to stream, on both APIs (`suswa.model.sse`,
  `anthropic.stream`, `openai.stream`). A server that answers with plain JSON
  works too. A stream that stops before its last event is a failed call.
- `Service.live` holds what the model has written in each turn being worked on,
  in memory only. The HTTP library can't send a response piece by piece, so the
  page polls it. `reasoning` adds up over the turn's model calls; `text` is the
  current call's, and is the answer only if that call uses no tool. `stage` goes
  up when the kept prompt has more in it, so the page knows when to read the
  turn's steps again.
- The local agent answers in plain text: `loopConfig` sets `replyTool` to false.
  Servers hold a tool call back until it is complete, so an answer sent through
  the `reply` tool could not stream.
- The reasoning is saved in the turn's file for the page. It is not part of the
  agent's memory, and a turn closed by a restart after a crash has none.
- Measured on 2026-12-22 with tools in the request: oMLX streams reasoning and
  text on both APIs. `muse-inference` 0.1.0rc7 streams the reasoning, but holds
  the text back and sends it in one piece at the end.

## Page

The page is a Unison program (`suswa.web`), compiled to WebAssembly by a changed
[Warp](https://share.unison-lang.org/@dfreeman/warp) (`:web_app`) and shown with a
changed [Proscenium](https://share.unison-lang.org/@dfreeman/proscenium). `web/` has only the
HTML that loads it, the style sheet and the icon. The one piece of JavaScript of our
own is `suswa.web.build.starter`, three lines that start the program. It shows chat 1:
there is one memory for everything.

It needs a browser with WebAssembly's garbage collection and tail calls: Chrome 119,
Firefox 121 or Safari 18.2. The tests use Chrome only.

| Part | What |
|---|---|
| `suswa.web.Call` | what the page and the service say to each other (see HTTP) |
| `suswa.web.markdown` | a reply's Markdown as HTML, which isn't safe yet |
| `suswa.web.html` | what may be shown of it |
| `suswa.web.note` | links to notes, and what Obsidian adds to Markdown |
| `suswa.web.page.PageState` | all that the page knows, and pure functions that change it |
| `suswa.web.page.Host` | what the page needs from around it, as an ability |
| `suswa.web.page.view` | what it shows |
| `suswa.web.page.browser` | `Host` in a browser: all that touches the DOM and the network |

- **Replies** are Markdown, with HTML from the knowledge bases in it. `markdown.toHtml`
  makes HTML of it, the browser's own parser reads that into a document where nothing
  runs, and `html.copy` builds a `html.Safe` from it, with only the elements and
  attributes on its lists. Only a `Safe` can be shown. Images
  become their alternative text, relative links become text, and a link shows
  the host it leads to. Blocks of HTML appear in a box, set apart from the
  agent's own words. MathML is shown; TeX is kept as code, not typeset.
- The content security policy allows only the page's own script, WebAssembly and style
  sheet, requests to the service, and images stored there. Other hosts are blocked.
- Images are dropped anywhere on the page or pasted, up to 8 in a message. The
  page redraws each one as PNG or JPEG, at most 1540 pixels long, which also
  drops a photo's location, and sends it to the service at once.
- A message stays in `localStorage` until the service has confirmed it. The page asks for
  news every 0.4 seconds while a turn runs, every 5 seconds otherwise, and not at
  all while the page is hidden.
- A second small icon there opens the message context: what the model was given for
  that answer, in sections: system prompt, tools, memory, messages
  whose line isn't written yet, this message and tool calls. The memory's lines are
  in columns: ID, role and text. An ID opens what is under its line, down to the
  message in full, also when the memory of today no longer shows the line. Each picture is
  where the model saw it, with its name under it, and opens in full size; answers from before that was kept list them at the
  end. Answers from before anything was kept say so. The service sorts the kept
  prompt (`given.ofPrompt`).
- While the model writes, the page shows its text as it comes. A small icon
  above each answer, also for past turns, shows all that happened before it, in
  order (`given.work`): the reasoning, what the model wrote between tool calls,
  and each tool call, which opens to the program or arguments and the result.
  Programs keep their lines and have colors (`suswa.web.unison.words`). It
  sits beside the question, so it takes no line of its own. The reasoning comes
  with the chat, the rest is loaded when it is opened. Of a turn that was tried
  again, it shows the last attempt. The
  page follows the end until the start of the answer reaches the top, and stops
  when the reader scrolls away or opens the reasoning.
- An open turn and the closed one it becomes are the same element, so what the
  reader opened stays open.

### Notes

A note that a reply or a tool's result names opens beside the chat, or over it on a
narrow screen. It can only be read.

- **In a reply** (`note.cite`), the ID of a note in one of `SUSWA_VAULTS` is a link, also
  in code, as `[[ID#Heading]]` and as the address of a Markdown link. An ID of another
  vault stays text, and so does everything in quoted HTML.
- **A passage** is `![[ID#Heading]]`. The page reads that section from the note, up to
  about 1500 characters, so it is what the note says now and not the model's copy.
  `#^name` is a block, and without a heading it is how the note starts. The passages of
  the newest reply are open; older ones are read when they are opened, because each asks
  the service. The model is told about IDs and passages (`loopConfigWith`).
- **A note's Markdown** goes the same way as a reply's, so nothing in it runs or loads.
  Then `note.dress` adds links to notes, callouts, tags and highlights. Frontmatter is
  folded, and `%%comments%%` and the names of blocks are left out. Images and other
  files are only named, and an embedded note is a link. Dataview, canvas and TeX
  aren't rendered.
- **Any note in the listed vaults can be opened**, not only those that the model has read,
  by who may see the chat. That is one account so far. More accounts need a decision
  about the vaults first (see [Signing in](#signing-in)).
- The icon in the bar over the note opens it in Obsidian. It appears once the note has
  loaded, because only then is it clear which file a link leads to.
- A vault that isn't open has to be opened first, so the page waits up to 60 seconds.

### Writing for the browser

- Warp is our copy of 1.4.2, the project `warp` in `codebase/`
  (`lib.suswa_warp_1_4_2` in `suswa`). There a `Text` is a sequence of
  characters, as in UCM, and values are read in versions 4 and 5 of UCM's
  format. `SuswaChanges` in that project lists the changes and how to make more.
- Proscenium is our copy of 0.4.3, the project `proscenium` in `codebase/`
  (`lib.suswa_proscenium_0_4_3` in `suswa`). It numbers the nodes of the page, so it
  doesn't have to find each one by its path. `SuswaChanges` there says more.
- What costs time is mostly how often a program goes from WebAssembly to JavaScript
  and back, less what it does there. So look for what is called for each character or
  line. `Text.filter`, `Text.takeWhile` and `captureAll` go through a text character by
  character. A pattern that is run on each line belongs in a definition of its own:
  then it is made once, and not for each line.
- The first load in a new browser also has to compile the page. Measure it apart from
  the loads after it, in a new Chrome each time.
- Proscenium's `Render.on` always calls `preventDefault`. So a listener for key
  presses, or for clicks around a `summary`, would break them: those are in
  `page.browser.listen`, which decides at once and gives the page an event.
- An effect or listener needs the page's whole set of abilities in its type,
  `{Held, Host, Parser}`, even if it uses one of them.
- The stack is small. A function that calls itself for each element of a list of
  thousands, as base's `Text.join` does, ends the page. `markdown.joined` doesn't.
- `Text.isEmpty`, `Text.size` and `Text.take` count characters from the start. In a loop
  over a long text compare with `""` instead.
- `JSValue.arrayBuffer` of a part of some bytes gives all of them. The bytes in a loaded
  answer are such parts. `page.browser.newPasskey` copies them first.

## Tests

- `suswa.local.tests.*` (pure) and `suswa.local.tests.io.*`.
- `bazel test //:local_crash_test`: the compiled service with a
  scripted model, killed with SIGKILL at random moments. `CRASH_SEED` repeats a
  run's choices, `CRASH_SECONDS` sets its length.
- `bazel test //:local_action_test`: a service with a tool that
  acts, killed while it does. Every action has to happen exactly once.
- `suswa.passkey.tests.*` (pure): the checks of what a device sends, with a stand-in
  for one (`passkey.tests.Device`) and a signature made by OpenSSL.
- `bazel test //:local_web_test`: the compiled service's page
  routes, signing in with that stand-in, access checks, images, keys and retry, with a scripted model.
  No test has a browser make a passkey.
- `bazel test //:local_stream_test`: live reasoning and text on
  both APIs, and the images the model gets, with a scripted model whose stream is cut at awkward places, breaks
  off, and goes on in a second try.
- `bazel test //:local_online_test`: the web through stand-ins for both engines:
  failover, resting engines, the monthly limit and where the keys go.
- `bazel test //:browser_test`: pages read with the real Chrome: late, endless, redirected,
  hanging and empty ones, files, dialogs, cookies, and that the service can't be reached. Manual,
  because it needs Chrome.
- `bazel test //:local_browser_test`: the same Chrome through the service, for a program in
  `run` and as a tool, with a scripted model. macOS only and manual.
- `bazel test //:files_test`: awkward files read with macOS's programs: encodings, PDFs,
  documents, folders, lists, pipes, and secrets behind links. macOS only.
- `bazel test //:disk_test`: changes to files in a temporary folder, with a stand-in for the Trash:
  what is refused, links, permissions. macOS only.
- `bazel test //:local_files_test`: files found with the real Spotlight through the service,
  for a program in `run` and as tools, with a scripted model. macOS only and manual: it makes
  a folder in the home folder and waits for the index.
- `bazel test //:local_code_test`: programs in `run`, with the real UCM: the
  example of the instructions, lookups, errors, and attempts to get out of the
  types, the compiler's sandbox and the check at loading. macOS only.
- `bazel test //:local_code_limits_test`: endless loops in a program, which is stopped as from the
  page, and in the compiler. macOS only.
- `bazel test //:local_knowledge_test`: `search` and `read` with a
  scripted model and a stand-in for Obsidian's program: ranking, Obsidian not
  running, a vault that opens slowly, refused paths, page limits, and that nothing else is called.
- `bazel test //:local_swap_test`: a new version in the middle of
  a turn, with old and new pages in use; a broken one, one that doesn't fit, the
  way back to the first, other settings, and a restart.
- `bazel test //:local_models_test`: loading on demand, unloading,
  a crash, another model in the middle of an answer, one that can't be loaded,
  and a killed service, with stand-ins for model servers.
- `suswa.web.page.tests.*` (pure): the page with a stand-in for the browser and the
  service (`page.tests.Stage`). Most of the page is tested there.
- `bazel test //:web_page_test`: the page as it ships, under the service's content
  policy, used in headless Chrome by another Unison program. The service is a stand-in that
  answers with `Call.answer`, as the real one does. Manual, because it needs Chrome.
- `bazel test //:web_replies_test`: replies in headless Chrome, with attacks and hostile
  sizes. Manual, because it needs Chrome.
- `bazel test //:local_programs_test --test_output=all`: twelve questions to the real
  model that need a program, over made-up notes, one of them to keep a note. It prints how many programs ran at
  the first try, with those that didn't. `:local_programs_nano_test` does the same
  with `local/nano.env`.
- `bazel test //:local_model_test --test_output=all`: real turns
  on the model in `local/model.env`, which it starts. Manual, because CI has no
  such model.
  `:local_nano_test` does the same with `local/nano.env`.
