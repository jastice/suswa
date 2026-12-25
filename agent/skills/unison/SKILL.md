---
name: unison
description: Use when writing, fixing, reviewing, explaining, or validating Unison language code, UCM workflows, Unison transcripts, Share dependency lookups, abilities, tests, documentation terms, or agent-training examples for Unison.
---

# Unison

A validation-first Unison workbench. Models have weak Unison priors and drift
into Haskell/Scala/ML syntax, so trust installed UCM output and local examples
over memory.

## Workflow

1. Load only the reference the task needs:
   - Writing or fixing code: `references/syntax-deltas.md`
   - UCM commands and codebase edits: `references/ucm-workflows.md`
   - Tests, watches, docs: `references/tests-and-docs.md`
   - Compiler/UCM errors: `references/error-recovery.md`
   - Files, processes, hashing, compression, sockets, C calls:
     `references/io-and-ffi.md`
   - Base-library names, signatures, argument order: `references/base-api.md`
   - `@unison/http` and `@unison/json`: `references/http-and-json.md`
   - Library lookup on Share: `references/share-api.md`
   - Transcripts and training corpus: `references/transcript-corpus.md`
2. Ground unfamiliar names in UCM (`find.all`, `view`, `docs`) or the Share
   API before using them.
3. Typecheck everything. Unchecked Unison is a draft, not a result.
4. When a UCM MCP server is connected, prefer it for search and typechecking.

## Hard Rules

- The UCM codebase is the source of truth; `.u` files are scratch buffers.
- Write explicit type signatures.
- New record types use 2.0's anonymous records (`{ x : Nat }`, `r@x`), not
  `type T = { x : Nat }`, which is deprecated (`references/syntax-deltas.md`).
- Numeric operators are not polymorphic: `use Nat + *`, `use Float /`, or
  qualify (`Nat.+`). Operators are infix; `Nat.+ a b` does not parse, but
  `(Nat.+) a b` does.
- Before concluding Unison can't do something, `find.all` it and consider the
  C FFI. `base` exposes only part of what `lib.builtins` has, and a project with
  base installed has no `lib.builtins` (`ls lib`).
- When recording an API learning, quote the exact signature from `view` or
  `find.all`, never a paraphrase of the argument order.
- Unison has no private names. Keep constructors at `Type.Ctor`; moving one out
  of the type's namespace breaks `merge`. Mark internals with an `internal.`
  namespace and say so in docs.
- Effects go in delayed computations (`'{IO, Exception} ()`), never in `>` watches.
- `add` for new names, `update` for existing ones.
- If docs, examples, and installed UCM disagree, trust UCM and note the version.

## In This Repo

- The code is on Unison Share, pinned in `codebase/share.lock`. You work in one live
  codebase: `codebase/live/` of the main checkout, also from a git worktree. AGENTS.md, "Changing the code", has the rules. Each repo project is a UCM
  project there. Open it with the pinned UCM (2.0.2):
  `bazel run //codebase:ucm -- -p <project>/main`. A system `ucm` may be a
  different version and must not be used on this codebase.
- The `unison` MCP server is UCM's own (`ucm mcp`, started by
  `bazel run //codebase:mcp`). It runs transcripts: `transcript-read-only`
  (find, view, typecheck, tests, Share reads), `transcript` (`update`,
  `lib.install`, branches), `transcript-io` (`run`, `io.test`) and
  `transcript-all`. `learn` explains topics. Start read-only; a disallowed
  command runs nothing and names the tool to use. Commands act on the current
  branch printed after each reply, so check it. Use four-backtick `unison`
  fences, and `transcript-file` for anything long. Replies over ~150 lines are
  written to a temp file.
- The current branch is stored in the codebase, so all agents share it, also over
  separate servers. Name the branch in every command (`suswa/my-topic> update`);
  `switch` and a bare `>` are not safe. `update`/`add` apply whatever the server
  loaded last, so run them only in the same transcript as, and right after, your
  own `unison` block. Fork with `suswa/main> branch my-topic`. Check `history` of a branch
  for foreign updates before merging, and check that the "Loading changes" list
  before each `update` names only your definitions.
- `update` that breaks dependents (e.g. a changed record type) switches the
  server to temp branch `update-<branch>` and writes `update-<branch>-<hash>.u`
  (dependents rewritten) into the server's working directory (use `find`). Paste
  it as the `unison` block on the real branch and `update` there
  (`delete.term.force` orphaned accessors first); `cancel` after
  `switch <project>/update-<branch>` drops the temp branch.
- `update` may append dependents to the loaded file; under `namespace a.b` the
  next `load` reads them as `a.b.a.b.x` and fails as ambiguous. Delete that tail.
  Keep sources elsewhere and `load` copies.
- A transcript stops at the first failed command, but earlier `update`s have
  already landed. Check with a read-only `todo`/`test` before re-running it.
- Libraries are added as needed: when a task needs one, `lib.install` it into
  that project (e.g. `lib.install @unison/base`).
  Libraries are stored once per codebase by hash. Check `ls lib` before using
  library functions: a project may have only `lib.builtins` or only base, and
  their names differ (see `references/io-and-ffi.md`, `references/base-api.md`).
- Projects with base installed (e.g. `suswa`) have `@unison/base` 7.20.0.
  7.21.0 (UCM 2.0's base) adds `IO.FilePath.getPermissions`/`setPermissions`,
  FFI callbacks, and fixes `TVar.state`. Move a project to it with `upgrade`,
  not by hand.
- The pre-commit hook pushes `main` of each project to Share and refreshes the pin
  and `src/unison/`. Run `tools/git/install.sh` once per clone.
- Declare new unique types and abilities with the full name as ID, e.g.
  `unique[suswa.mem.Note] type suswa.mem.Note`. `update` keeps the ID a type
  already has, so it has to be right the first time.
  Add a new type in an `update` of its own, before the code that uses it: in one
  `update` with changes to existing code it gets a random ID, and only
  `//:src_rebuild_test` notices.
- Validate with `bazel test //... --//codebase:live=<branch>`. Without the flag, Bazel
  tests the pinned code, not what you just changed.

## Docs

- Language and tour: https://www.unison-lang.org/docs/
- Record types (2.0): https://www.unison-lang.org/docs/fundamentals/data-types/record-types/
- UCM 2.0 release notes: https://github.com/unisonweb/unison/releases/tag/release%2F2.0.2
- UCM commands: https://www.unison-lang.org/docs/ucm-commands/
- Testing: https://www.unison-lang.org/docs/usage-topics/testing/
- Documentation literals: https://www.unison-lang.org/docs/usage-topics/documentation/
- Abilities: https://www.unison-lang.org/docs/language-reference/abilities-and-ability-handlers/
- Transcripts: https://www.unison-lang.org/docs/tooling/transcripts/
- UCM MCP: https://www.unison-lang.org/docs/usage-topics/mcp-setup/
