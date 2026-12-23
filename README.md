# suswa

<img src="docs/logo.svg" alt="The suswa logo: Mount Suswa's two calderas from above" width="300">

An agent with a memory that doesn't forget, written in
[Unison](https://www.unison-lang.org/). Conversations are kept as a
content-addressed tree of one-line summaries stored as git objects. The agent sees
the whole chat: recent messages with a line each, older ones with a line for
more and more of them, and it can zoom from any line back to the full messages.

It is an experiment, not a product. It runs in three shapes:

- **Local service:** chat in the browser with a model on your own machine. See
  [docs/CONTRACT-4L.md](docs/CONTRACT-4L.md).
- **Harness on a host:** a webhook server calling the Anthropic API, with a
  Cloudflare Worker in front. See [docs/CONTRACT-4A.md](docs/CONTRACT-4A.md) and
  [deploy/](deploy/README.md).
- **MCP server for another agent:** the turn protocol as tools. See
  [docs/CONTRACT-4G.md](docs/CONTRACT-4G.md).

## Build and test

You need [Bazelisk](https://github.com/bazelbuild/bazelisk) (or the Bazel in
`.bazelversion`), on macOS or Linux. Bazel downloads the pinned UCM and the other
toolchains. The tests need no model and no API key: they use scripted stand-ins.

```sh
bazel test //...                             # Unison tests, service tests, export freshness, docs
bazel test --config=fake //rules_unison:all  # ruleset smoke tests, fake UCM
bazel test //:web_render_test                # needs Chrome; CHROME names the binary (--test_env=CHROME)
fake/e2e-harness.sh                          # the harness against a fake Worker and API
(cd worker && npm ci && npm run typecheck && npm test)
```

## Run the local service

macOS on Apple silicon only. These download model weights the first time.

```sh
bazel run //:serve       # Muse Glimmer 1.5, 17 GiB; needs muse-inference installed
bazel run //:serve_nano  # Mistral 5 Nano, 55 GiB, in ds4
```

## Change the code

The SQLite codebase in `codebase/` is the source of truth; `src/suswa.u` is a
reviewable export of it. Use the pinned UCM, since an older one can't open a
codebase that a newer one has migrated.

```sh
bazel run //codebase:ucm -- -p suswa/main
bazel run //:src_update   # refresh the export after a change
tools/git/install.sh      # once per clone: git hooks and the codebase merge driver
```

Agents get UCM's MCP server through `.mcp.json`, and the project's skills with
`bazel run //agent:claude_setup` (or `//agent:codex_setup`).

## Layout

| Path | What |
|---|---|
| `codebase/`, `src/` | The Unison code and its text export |
| `local/`, `web/` | The local service's scripts, tests and web page |
| `worker/` | The Cloudflare Worker (TypeScript) |
| `deploy/`, `fake/`, `mcp/` | Host deployment, stand-ins for tests, MCP check |
| `rules_unison/` | Bazel rules for Unison codebases |
| `tools/git/` | Pre-commit hook and UCM merge driver |
| `agent/` | Agent skills |
| `docs/` | How the parts work |

The project was called agentmem; some deployment names still are.

## License

[Apache 2.0](LICENSE). Libraries stored in the codebase keep their own terms:
[THIRD_PARTY.md](THIRD_PARTY.md).
