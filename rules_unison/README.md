# rules_unison

`rules_unison` is a v0 Bazel ruleset for using a vendored Unison codebase at
monorepo boundaries.

The ruleset does not try to replace `ucm` for day-to-day Unison development.
Instead, it lets Bazel observe a committed codebase, build runnable artifacts,
run namespace-scoped tests, and enforce that generated Unison sources have been
loaded into the codebase.

## Current Status

Implemented:

- `unison_codebase`
- `unison_namespace`
- `unison_slice`
- `unison_binary`
- `unison_test`
- `unison_program_test`
- `unison_database` (a project branch as a codebase file, for programs that compile Unison code; a `unison_binary` finds its UCM in `UNISON_UCM`)
- `unison_generated_sources`
- `unison_codegen_freshness_test`
- `unison_export` and the `unison_source` macro
- `unison_ucm` and `unison_mcp` (interactive UCM and its MCP server on the live codebase, via `bazel run`)
- `ucm.share` and `unison_pinned_codebase` (a project on Unison Share, pinned by hash)
- `unison_toolchain`, plus a module extension that downloads a pinned UCM

Not yet implemented:

- Proto-to-Unison generation; use an external generator that emits `.u` files.

The implementation deliberately uses UCM's `.usync` format as the slice
artifact. Each `unison_codebase` target exports one project/branch from the
SQLite file to a `.usync` file; every other rule reads only that export. The
export is byte-deterministic, so editing one UCM project in a shared codebase
only reruns that project's actions. `unison_binary` takes a closure slice of
`main`, imports it into a sandbox codebase, runs `compile` to produce `.uc`
bytecode, and wraps it in a launcher that calls `ucm run.compiled`.
`unison_test` imports the project export into a fresh codebase and runs UCM
tests, so results are never served from UCM's own test cache. `unison_codegen_freshness_test` loads generated `.u`
files into a temporary codebase and compares a `name kind hash` manifest against
the real codebase.

## Toolchain Setup

`rules_unison` downloads a pinned UCM release from GitHub (checksummed) for the
execution platform (macOS and Linux, arm64 and x64):

```starlark
ucm = use_extension("//rules_unison:extensions.bzl", "ucm")
ucm.toolchain(version = "2.0.2")
use_repo(ucm, "ucm_toolchains")

register_toolchains("@ucm_toolchains//:all")
```

Known versions and their digests live in `_RELEASES` in `extensions.bzl`. To add
one, copy the asset digests from
`gh release view release/<version> --repo unisonweb/unison --json assets`.

Newer UCMs migrate a codebase's schema when they open it, and older UCMs then
refuse it. Use `unison_ucm` (below) for interactive work so everyone edits with
the pinned version.

To use a different UCM binary, define your own toolchain:

```starlark
load("//rules_unison:defs.bzl", "unison_toolchain")

unison_toolchain(
    name = "ucm_impl",
    ucm = "//tools/ucm:ucm",
)

toolchain(
    name = "ucm",
    toolchain = ":ucm_impl",
    toolchain_type = "//rules_unison:toolchain_type",
)
```

and register it with `register_toolchains("//tools/ucm:ucm")`.

After registration, normal `unison_*` targets do not mention UCM.

## Basic Usage

Load the rules from `defs.bzl`:

```starlark
load(
    "//rules_unison:defs.bzl",
    "unison_binary",
    "unison_codebase",
    "unison_codegen_freshness_test",
    "unison_generated_sources",
    "unison_namespace",
    "unison_test",
)
```

Declare one target per UCM project in the committed codebase:

```starlark
unison_codebase(
    name = "main",
    db = ".unison/v2/unison.sqlite3",
    srcs = glob([".unison/v2/unison.sqlite3-wal"], allow_empty = True),
    project = "my_project",
)
```

The `db` must point at the committed SQLite file, either
`CODEBASE_ROOT/.unison/v2/unison.sqlite3` for normal UCM-created codebases or
`CODEBASE_ROOT/v2/unison.sqlite3` for stripped/synthetic test fixtures. UCM
uses SQLite WAL mode, so include the `-wal` file in `srcs` to see writes from a
UCM session that is still open.

Build a binary:

```starlark
unison_binary(
    name = "server_bin",
    codebase = ":main",
    main = "Server.main",
)
```

Run tests under a namespace-like scope:

```starlark
unison_namespace(
    name = "server",
    codebase = ":main",
    terms = ["Server.**", "Handlers.**"],
)

unison_test(
    name = "server_test",
    namespace = ":server",
)
```

Check generated-source freshness:

```starlark
unison_generated_sources(
    name = "api_unison_sources",
    srcs = [":generated_api_u"],
    namespace = "lib.api.gen",
)

unison_codegen_freshness_test(
    name = "api_unison_fresh",
    codebase = ":main",
    generated = [":api_unison_sources"],
)
```

## Codegen Workflow

Use whichever generator produces your `.u` files, wrap those files with
`unison_generated_sources`, and add `unison_codegen_freshness_test` to CI.

The freshness test is the enforcement point: it fails if the generated namespace
in the vendored codebase does not match the generated `.u` sources.

## Rule Reference

### `unison_codebase`

Declares a vendored Unison codebase.

Key attrs:

- `db`: required SQLite database file, expected at either
  `CODEBASE_ROOT/.unison/v2/unison.sqlite3` or `CODEBASE_ROOT/v2/unison.sqlite3`
- `srcs`: additional codebase files, such as the SQLite `-wal` file
- `project`: UCM project name; empty means the codebase's default project
- `branch`: branch within the project, defaulting to `main`

Its output is `<name>.usync`, an export of that branch. All other rules depend
on this export rather than on the SQLite file.

### `ucm.share` and `unison_pinned_codebase`

A project on Unison Share instead of a vendored database:

```starlark
ucm.share(
    name = "my_code",
    pins = "//:share.lock",
    project = "@me/my_project/main",
)
use_repo(ucm, "my_code")
```

`share.lock` has a line `@me/my_project/main #hash` for each project, with the full
hash of the branch (its causal hash, which covers its history). `@my_code//:codebase`
then goes wherever a `unison_codebase` does, except in `unison_ucm` and `unison_mcp`.

UCM can't clone a hash, so the fetch clones the branch and resets to the hash. The
hash has to stay in the branch's history: don't rewrite that. Clones are kept in
`~/.cache/rules_unison` (`UNISON_SHARE_CACHE`), so a new pin only downloads what is
new. A private project needs a UCM login on the machine.

Share keeps one version of each definition, and hashes leave out the names of local
variables. So a clone can have other variable names than the codebase it was pushed
from, if someone uploaded the same definition before. Make text exports from the pin.

### `unison_namespace`

Names a dynamic discovery scope over a codebase. v0 test execution supports
plain namespaces and trailing `.**` scopes.

### `unison_slice`

Exports a `.usync` slice from a codebase.

The default `slice_strategy = "closure"` resolves term hashes, aliases those
terms into a sandbox-only branch, and exports that branch. `slice_strategy =
"branch"` exports the whole selected branch and is simpler but coarser for
caching.

### `unison_binary`

Compiles a main term from a `.usync` slice to `<name>.uc` bytecode. The target
itself is a launcher script that runs `ucm run.compiled <name>.uc`, so
`bazel run` works and the target can be used as `data` by downstream tests. UCM
is a runtime dependency of the launcher (it is in its runfiles).

### `unison_test`

Runs UCM pure tests for a `unison_namespace`. The test runner imports the
project's `.usync` export into a fresh sandbox codebase before invoking UCM.

### `unison_program_test`

Compiles `main` as `unison_binary` does and runs it as a test, with `args`: it
fails when the program raises. `data` and its runfiles are there for it to start.
For checks that need `IO`, such as those that drive another process; `unison_test`
runs pure tests only.

### `unison_generated_sources`

Wraps generated `.u` files and records the namespace they are expected to define.

### `unison_codegen_freshness_test`

Loads generated `.u` files into a temporary codebase, lists names under the
target namespace in both generated and actual codebases, resolves each name to
`kind hash`, and diffs the manifests.

### `unison_export` / `unison_source`

`unison_export` pretty-prints a namespace from a codebase into a directory of
`.u` files with `edit.namespace`: one file per child namespace, plus one named
after the namespace for the definitions directly in it. The output is
deterministic, and the action only reruns when the codebase changes.

`unison_source(name, codebase, namespace, src_dir)` keeps a committed export in
sync, for reading, search and diffs:

```starlark
unison_source(
    name = "src",
    codebase = ":codebase",
    namespace = "demo",
    src_dir = "src/unison",
)
```

- `bazel run :src_update` replaces the `.u` files in `src/unison` with a fresh
  export.
- `bazel test :src_test` fails if `src/unison` is stale.

`src_dir` must hold only the export. The SQLite codebase stays the source of
truth.

`bazel test :src_rebuild_test` checks that the export loads back: it deletes the
namespace from a copy of the codebase, loads the `.u` files, and compares names
and type hashes before running the tests (see `tools/rebuild_test.sh`).
Libraries are not part of the export.

* **Unique types need their name as ID:** `unique[demo.T] type demo.T`. The
  export prints it that way, so a type created without it has a different hash
  when loaded back, and the test fails. `update` keeps the ID a type already has:
  delete the type and add it again.
  Save new types on their own first: an `update` that also changes definitions
  with dependents gives the new types in it random IDs.
* A definition with several names is exported under one of them.

### `unison_ucm`

`bazel run`s the toolchain's UCM on the live workspace codebase, e.g.
`bazel run //codebase:ucm -- -p my_project/main`.

With `share_with_worktrees = True` (also on `unison_mcp`), a linked git worktree
opens the codebase of the main checkout, so that all worktrees work in one.
`unison_codebase` has `branch_flag`, a `string_flag` that picks the UCM branch to
build from.

### `unison_mcp`

`bazel run`s UCM's MCP server (`ucm --codebase <workspace codebase> mcp`) using
the registered toolchain's UCM. It serves the live source-tree codebase, not a
sandbox copy, so edits made through MCP land in the repo. Example agent config
(`.mcp.json`):

```json
{"mcpServers": {"unison": {"command": "bazel",
  "args": ["run", "--noshow_progress", "--ui_event_filters=-info,-stdout", "//codebase:mcp"]}}}
```

### `unison_toolchain`

Defines the UCM executable used by `rules_unison` actions.
Wrap it with Bazel's native `toolchain(...)` rule and register that wrapper with
`register_toolchains(...)`.

## Constraints

- A registered `//rules_unison:toolchain_type` toolchain is required for rules
  that invoke UCM.
- v0 closure slicing supports term roots only.
- Helper scripts parse human-readable UCM output for `names`, `find`, and test
  results. Treat that as provisional until there is a machine-readable UCM mode
  or version-pinned golden coverage.
- Actions use sandbox-local writable codebase copies because the current UCM
  commands used here need writable codebases. The design target is narrower
  read-only queries plus writable sandboxes only where necessary.

## Testing This Package

This repo includes fake-`ucm` smoke tests so the rule wrappers and helper scripts
can be tested without Unison installed. They need the fake toolchain:

```sh
bazel test --config=fake //rules_unison:all
```

`--config=fake` (defined in `.bazelrc`) adds `//rules_unison:fake_ucm_toolchain`
with `--extra_toolchains`, which takes precedence over the registered pinned
toolchain.
