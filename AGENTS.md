# Guidance for agents

## Languages

The lowest verification bar in this repository is strictly typed code. It holds
for every language and for tests as much as for the rest.

* **Unison is the default language.** Everything that can reasonably be run or
  tested from Unison is: programs, the web page, tests, stand-ins for servers and
  programs, and checks that drive another process or a browser.
* **The web page is Unison**, compiled to WebAssembly (`suswa.web`, see
  [CONTRACT-4L](docs/CONTRACT-4L.md#page)). It and the service share their types
  (`suswa.web.Call`), so nothing between them is described twice.
* **Strict TypeScript** is for the hosted harness's Worker. Keep `strict` and the
  other checks of its `tsconfig.json` on. No `any`, and no cast where a check
  can narrow the type.
* **Typed Python only where the alternatives are cumbersome.** There is none in
  the repository now. New Python needs a reason, full annotations and a strict
  type check that runs with the tests.
* **Shell** is for starting and installing things: launchers, deployment, git
  hooks and the Bazel rules' tools. Logic and checks belong in Unison.

## Tests

* A check that drives a process is a Unison `main` that raises when it fails,
  run by `unison_program_test` (see [rules_unison](rules_unison/README.md)).
  `suswa.testing` has the helpers for HTTP servers, processes and waiting.
* A pure check is a `test>` watch, run by `bazel test //...`. The page is tested
  this way too, with `suswa.web.page.tests.Stage` for the browser and the service.

## Changing the code

The Unison code is hosted on Unison Share: `@jastice/suswa`, and our copies of its
libraries, `@jastice/warp` and `@jastice/proscenium`. `codebase/share.lock` pins the
hash of each that belongs to a git commit, and Bazel builds from that pin.

You change it in the live codebase, `codebase/live/` in the main checkout, which is
not in git. The MCP server and `bazel run //codebase:ucm` open it from every git
worktree too. `bazel run //codebase:setup` creates it in a new clone.

* **Always name the branch** in UCM commands: `suswa/my-topic> update`, never
  `> update`. The current branch is stored in the codebase, so another agent can
  change it between your commands.
* **Small, finished changes** go straight to `suswa/main`. If UCM says that another
  process updated the codebase, run the command again.
* **Anything longer** gets a UCM branch: `suswa/main> branch my-topic`. Merge often
  in both directions, which takes about a second while the branches are close:
  `suswa/my-topic> merge /main`, then `suswa/main> merge /my-topic`, then delete it.
* **Test before you commit.** `bazel test //...` alone tests the pinned code. For the
  live code, name its branch: `bazel test //... --//codebase:live=main`, or
  `=my-topic`. In a worktree, first run `bazel run //codebase:copy_shared`. There
  `//:src_test` fails, since `src/` is the export of the pinned code.
* **Every commit in the main checkout takes `suswa/main` along**, and `main` of the
  other two. The pre-commit hook pushes what is new to Share, moves the pin and
  refreshes `src/`. So `main` must always be fit to commit. A worktree commits other
  files only.
* **Never rewrite `main`'s history on Share** (`push.force`, `squash`): older commits
  pin hashes in it.

`src/unison/` is an export for reading and search, which the hook refreshes. Don't
edit it by hand.
