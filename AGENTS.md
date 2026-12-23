# Guidance for agents

## Languages

The lowest verification bar in this repository is strictly typed code. It holds
for every language and for tests as much as for the rest.

* **Unison is the default language.** Everything that can reasonably be run or
  tested from Unison is: programs, tests, stand-ins for servers and programs,
  and checks that drive another process or a browser.
* **Strict TypeScript is the default for frontends.** Keep `strict` and the
  other checks of the existing `tsconfig.json` files on. No `any`, and no cast
  where a check can narrow the type.
* **Typed Python only where the alternatives are cumbersome.** There is none in
  the repository now. New Python needs a reason, full annotations and a strict
  type check that runs with the tests.
* **Shell** is for starting and installing things: launchers, deployment, git
  hooks and the Bazel rules' tools. Logic and checks belong in Unison.

## Tests

* A check that drives a process is a Unison `main` that raises when it fails,
  run by `unison_program_test` (see [rules_unison](rules_unison/README.md)).
  `suswa.testing` has the helpers for HTTP servers, processes and waiting.
* A pure check is a `test>` watch, run by `bazel test //...`.

## Changing the code

The codebase in `codebase/` is the source of truth. `src/unison/` is its export:
refresh it with `bazel run //:src_update` and don't edit it by hand.
