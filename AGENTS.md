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

All Unison code is in one codebase: the main checkout's `codebase/`. The MCP
server and `bazel run //codebase:ucm` open it from every git worktree too.

* **Always name the branch** in UCM commands: `suswa/my-topic> update`, never
  `> update`. The current branch is stored in the codebase, so another agent can
  change it between your commands.
* **Small, finished changes** go straight to `suswa/main`. If UCM says that another
  process updated the codebase, run the command again.
* **Anything longer** gets a UCM branch: `suswa/main> branch my-topic`. Merge often
  in both directions, which takes about a second while the branches are close:
  `suswa/my-topic> merge /main`, then `suswa/main> merge /my-topic`, then delete it.
* **Test a branch** in the main checkout with
  `bazel test //... --//codebase:branch=my-topic`. In a worktree, first run
  `bazel run //codebase:copy_shared`, since Bazel reads the checkout's own copy.
* **Only the main checkout commits `codebase/` and `src/`.** Such a commit has
  everything in the codebase, so `suswa/main` must always be fit to commit. In a
  worktree the pre-commit hook refuses it. Change other files there, and commit the
  codebase together with them if they depend on each other.

The codebase in `codebase/` is the source of truth. `src/unison/` is its export:
refresh it with `bazel run //:src_update` and don't edit it by hand.
