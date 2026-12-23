# Transcript And Corpus Authoring

Optimize for first-try working Unison. Spend examples on what models get
wrong, not on algorithms they already know.

## Transcript Pattern

````markdown
# One focused learning goal

``` ucm
scratch/main> builtins.mergeio lib.builtins
```

``` unison
square : Nat -> Nat
square n =
  use Nat *
  n * n

test> square.tests.ex1 =
  if square 4 == 16 then [Ok "square 4"] else [Fail "square 4"]
```

``` ucm
scratch/main> add
scratch/main> test square.tests
scratch/main> view square
```
````

Run with `ucm transcript file.md` (writes `file.output.md`). Each transcript
gets a fresh codebase at `scratch/main` with nothing installed: use
`builtins.mergeio lib.builtins` for minimal examples (then `Doc2` and
hand-built `Result`s, see `tests-and-docs.md`), or `lib.install @unison/base`
when you need base. If a `unison` block contains a doc with a fenced code
block, fence the stanza with four backticks.

Useful stanza modifiers:

- `:hide` suppresses noisy output in the `.output.md`.
- `:error` marks a failure as expected and lets the transcript continue.
- `:bug` marks a failure as unexpected and useful for bug reports.

## Quality Bar

- Self-contained setup in the first UCM stanza.
- One or two learning goals, not a kitchen sink.
- Explicit type signatures for definitions.
- At least one test or watch expression where appropriate.
- Generated `.output.md` committed alongside `.md` when this is corpus material.

## High-Value Categories

- Abilities end-to-end: declare ability, call constructor, write handler, run.
- Anonymous records (new in UCM 2.0, no prior anywhere): literals, `r@field`,
  `r@{ f : @f + 1 }` updates, record patterns, `type T = T { ... }` wrappers.
- UCM workflow: `add` vs `update`, `edit`, `find :`, `view`, `todo`, dependency inspection.
- Name disambiguation and numeric namespace errors.
- Base-library fluency: `List`, `Map`, `Set`, `Text`, `Bytes`, `Optional`, `Either`, numeric conversions.
- Effect boundaries: pure function vs delayed `{IO}` program vs tests.
- Error-recovery trajectories: broken code, compiler message, minimal fix.

## Error Trajectories

Do not hide the failed stanza. Keep:

- The broken code.
- The exact compiler/UCM output.
- The minimal corrected code.
- The command proving it now typechecks or tests pass.

This is more useful to future agents than a polished success-only example.
