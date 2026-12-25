# suswa

<img src="docs/logo.svg" alt="The suswa logo: Mount Suswa's two calderas from above" width="300">

<img src="docs/GVP-11476.jpg" alt="Mount Suswa from above, in false color: the dark inner caldera inside the older, wider one" width="100%">

An agent with a memory that doesn't forget, written in
[Unison](https://www.unison-lang.org/). Conversations are kept as a
content-addressed tree of one-line summaries stored as git objects. The agent sees
the whole chat: recent messages with a line each, older ones with a line for
more and more of them, and it can zoom from any line back to the full messages.

It is an experiment, not a product. It runs as one service on your own machine:
you chat with it in the browser, a local model answers, and the memory is a git
repository on disk. No API key or cloud account is needed. The model can look at
images, search and read your files and Obsidian notes, search the web, and write and run
Unison programs. Web searches go to Keenable or Exa; `SUSWA_SEARCH=none` turns them off, and `SUSWA_FILES=no` the
access to files, and `SUSWA_CHANGES=no` only changes to them. With your approval for
each one, its programs can also start other programs and do anything else that you may;
`SUSWA_FULL_ACCESS=no` turns that off.
[docs/CONTRACT-4L.md](docs/CONTRACT-4L.md) has the details.

## Run

macOS on Apple silicon only. Each command downloads its model weights the first
time.

```sh
bazel run //:serve       # Muse Glimmer 1.5, 17 GiB; needs muse-inference installed
bazel run //:serve_nano  # Mistral 5 Nano, 55 GiB, in ds4; needs an M4 or later and Xcode
```

Then open http://127.0.0.1:8790. The state is in `~/.local/state/suswa`.
`bazel run //:swap` loads a new build into the running service, and
`local/launchd.sh install` deploys it to start at login; after that,
`local/launchd.sh update` deploys a new build without a restart.

To use it from your phone, put it on your Tailscale network and add a passkey with
`bazel run //:passkey -- add`: see [Signing in](docs/CONTRACT-4L.md#signing-in).

## Build and test

You need [Bazelisk](https://github.com/bazelbuild/bazelisk) (or the Bazel in
`.bazelversion`), on macOS or Linux. Bazel downloads the pinned UCM and the other
toolchains. The tests need no model and no API key: they use scripted stand-ins.

```sh
bazel test //...                             # Unison tests, service tests, export freshness, docs
bazel test --config=fake //rules_unison:all  # ruleset smoke tests, fake UCM
bazel test //:web_page_test //:web_replies_test //:browser_test  # need Chrome; CHROME names the binary (--test_env=CHROME)
```

CI also checks the TypeScript of the [hosted harness](#the-hosted-harness)'s Worker:

```sh
(cd worker && npm ci && npm run typecheck && npm test)
```

Which language to use for what is in [AGENTS.md](AGENTS.md).

## Change the code

The Unison code is on [Unison Share](https://share.unison-lang.org/@jastice/suswa),
and `codebase/share.lock` pins the hash that belongs to each git commit. Bazel fetches
it; while the projects are private, that needs a login (`auth.login` in UCM).
`src/unison/` is a text export, one file per namespace, for reading and search.

```sh
tools/git/install.sh      # once per clone: the pre-commit hook
bazel run //codebase:setup                  # once: a local codebase to work in, from Share
bazel run //codebase:ucm -- -p suswa/main   # one at a time; MCP servers can run beside it
bazel test //... --//codebase:live=main     # test the local codebase instead of the pin
```

The pre-commit hook pushes new Unison code to Share, and adds its pin and export to
the commit.

All git worktrees use the main checkout's local codebase, with UCM branches for work in
progress. [AGENTS.md](AGENTS.md#changing-the-code) has the rules.

Agents get UCM's MCP server through `.mcp.json`, and the project's skills with
`bazel run //agent:claude_setup` (or `//agent:codex_setup`).

## Layout

| Path | What |
|---|---|
| `codebase/`, `src/` | The pin of the Unison code, the local codebase, and the text export |
| `local/` | The local service's scripts and settings |
| `web/` | The web page's HTML shell and style sheet; the page itself is Unison (`suswa.web`) |
| `third_party/` | The ds4 model server's build |
| `rules_unison/` | Bazel rules for Unison codebases |
| `tools/git/` | Pre-commit hook, which pushes to Unison Share |
| `agent/` | Agent skills |
| `docs/` | How the parts work |
| `worker/`, `deploy/` | The hosted harness: Cloudflare Worker and host deployment |

## The hosted harness

The first shape of suswa, before the local service: a Cloudflare Worker with
chat endpoints and the memory, and a harness on a host that calls the Anthropic
API. It is not how suswa runs now. The code and its tests are still
here. See [docs/CONTRACT-4A.md](docs/CONTRACT-4A.md),
[docs/CONTRACT-4G.md](docs/CONTRACT-4G.md) and [deploy/](deploy/README.md).

The project was called agentmem; some deployment names still are.

## License

[Apache 2.0](LICENSE). Libraries that the Unison code includes keep their own terms:
[THIRD_PARTY.md](THIRD_PARTY.md).

The photo of Mount Suswa
([GVP-11476](https://volcano.si.edu/gallery/photos/GVP-11476.jpg), Global
Volcanism Program) is © Smithsonian Institution, used as fair use under its
[terms of use](https://www.si.edu/termsofuse). The Apache license does not cover
it.
