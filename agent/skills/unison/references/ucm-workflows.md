# UCM Workflows

## Mental Model

- UCM watches `.u` files in the current directory, typechecks them, evaluates
  pure watches, and reports what `add`/`update` would change.
- Definitions are identified by content hash; renaming does not change a hash.
- Projects contain branches; dependencies live under `lib`.

## New Code

```ucm
scratch/main> project.create myProject
myProject/main> load scratch.u
myProject/main> add
myProject/main> test
myProject/main> view myDefinition
```

`project.create` installs `base` into `lib` automatically.

## Editing Existing Code

```ucm
myProject/main> edit target.term
myProject/main> update
myProject/main> todo
myProject/main> test
```

`edit` prepends the definition to `scratch.u`. `update` replaces same-name
definitions and propagates to dependents; if it cannot finish, it writes the
affected dependents back into `scratch.u`. `todo` lists what remains.
`edit.namespace ns` writes a whole namespace to `scratch.u`;
`edit.to other.u foo` prepends `foo` to another file (created if missing).

A failed `update`, `merge` or `pull` writes the affected definitions to a fresh
scratch file and names it. A conflicted `merge` writes a file with diff3
conflict markers; no external merge tool is needed.

## Structural Find And Rewrite

```unison
rule1 x = @rewrite term x + 1 ==> Nat.increment x
```

- `rewrite.find :rule1` lists definitions in the branch (not `lib`) that match
  the left side. `edit 1-<n>` brings them into the scratch file.
- `rewrite :rule1` rewrites the branch into a new file
  `rewrites/<date>-<guid>.u`; nothing changes until you `load` and `update` it.
  `rewrite :rule1 some.namespace` limits it; `rewrite :rule1 foo.u` rewrites
  that file in place and saves the old version under `rewrites/`.
- `:r1,r2` names rules in the last typechecked file (else the branch);
  `foo.u:r1` names them in a file.

`move.term a b` leaves `a.doc` behind; move the doc too.

Before a risky update: `dependents target.term`, `dependencies target.term`.

## Finding Definitions

```ucm
myProject/main> find.all reverse
myProject/main> find.all : [a] -> [a]
myProject/main> view List.reverse
myProject/main> docs List.reverse
```

`find` searches only your code and skips `lib`; use `find.all` for library
functions. `find : Type` / `find.all : Type` search by type. `docs foo` prints
the signature, then the docs. For Share, see `share-api.md`.

## Dependencies

```ucm
myProject/main> lib.install @unison/base
myProject/main> lib.install @unison/base/releases/7.21.0
```

To move an installed library to a new release, use `upgrade`, not a second
`lib.install`.

Older transcripts use `pull @unison/base/releases/X.Y.Z lib.base`.

## Running Programs

```unison
hello : '{IO, Exception} ()
hello = do printLine "Hello"
```

```ucm
myProject/main> run hello
myProject/main> compile hello hello
```

`compile` writes `hello.uc`; run it with `ucm run.compiled hello.uc`.

A `.uc` file only runs with the UCM version that compiled it. The MCP server's is
the pinned one, not a system `ucm`. It is portable across platforms: one compiled
on macOS arm64 ran on Linux x86_64, FFI included.

`ucm -c <codebase> run <project>/<branch>:.<term>` runs a term from a codebase; the
leading `.` is required. `ucm transcript file.md` always uses a new, empty
codebase; `ucm transcript.fork -C <codebase> file.md` uses a copy of an existing one.

`bundle hello hello` (UCM 2.0, experimental) writes a standalone executable
`hello` that runs without UCM or a codebase; arguments go to the program
(`IO.getArgs`). It embeds the program in a copy of `unisonrt`, which ships in
the UCM release next to the `unison` binary. 24 MB on macOS arm64.

The runtime is an interpreter by default. `ucm --jit on` (or `UNISON_JIT=on`)
turns on the LLVM JIT, typically 5-10x faster; it needs LLVM 20+
(`UNISON_LLVM_LIB` points at the library), else UCM says so and interprets.
Optimizer passes are on by default in 2.0; `UNISON_OPTIMIZATIONS=none` turns
them off (see `error-recovery.md`).

Through the MCP server, `printLine` output of a probe appears as "Standard
output of the transcript" after `run`. A throwaway `go : '{IO, Exception} ()`
in a second `unison` block plus `> run go` needs no `add`.

## History

Prefer non-destructive operations: `history`, `reflog`, `undo`,
`reset #hash`. Avoid force operations unless explicitly asked.

Since 2.0, `undo` steps the current branch back one `reflog` entry (no
further back than the last `reset`) and `redo` steps forward again, until the
next change to the branch.
