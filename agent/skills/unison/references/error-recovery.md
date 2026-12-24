# Error Recovery

## Triage Loop

1. Read the first error literally.
2. Classify: parse, name resolution, type mismatch, ability mismatch, update
   frontier, or test failure.
3. Make the smallest fix for that class and re-run UCM.
4. In transcript/corpus work, keep both the failure and the fix.

## By Class

**Parse error near an operator.** Operators are infix only. `Nat.+ a b` fails;
write `a Nat.+ b` or `use Nat +` and `a + b`.

**Parse error with no location.** "I got confused here:" followed by nothing,
then "expecting one of these instead: * binding". Seen when a `>` watch uses
`termLink` or `typeLink` on a name that exists only in the scratch file: links
need a name already in the codebase. In a definition, the same mistake reads
"I couldn't find a term for foo". To find the cause, split the block into
small blocks.

**Ambiguous or missing name.** `find.all name`, `find.all : In -> Out`,
`view fully.qualified.name`, then add a precise `use` or qualify the call.
With only `lib.builtins`, `base` names don't exist: `Nat.<` is `Nat.lt`,
`Bytes.append` is `Bytes.++`, and there is no `printLine` (see
`io-and-ffi.md`). Or `lib.install @unison/base`. The reverse also holds: names
that exist only in `lib.builtins` (`IO.forkComp`, `FFI.openDLL`) don't resolve
once base is installed (see `base-api.md`).

**Parse error with no location or the wrong location.**
- "I was expecting: binding" after a tuple destructure whose argument is a
  multi-line lambda inside `test.verify do`: name the lambda as a local
  function and pass it.
- "surprised to find a }}" pointing at the next doc block: a doc comment holds
  a lone `*` in `''...''`. Double-backtick inline code (``int *``) is parsed as
  Unison ("closing ')' without '('"); use `''text''` for non-Unison text.
  Bisect long files by typechecking `head -N`.
- Several `labeled "x" do ...` lines inside a parenthesised lambda parse the
  next `labeled` as extra arguments: use a named function.
- `cases A -> x; _ -> y` on one line parses `x` as an action in a block: put
  alternatives on separate lines in a named function.

**Misleading type errors.**
- "couldn't figure out what suswa.git.ObjectId refers to": a record
  constructor lives under the type name (`ObjectId.ObjectId`). Inside a
  `namespace ...tests` file a bare constructor fails.
- "expected (Text, a), found [(Text, a1)]": a nested cons pattern in a tuple
  pattern (`(k, a) +: (k2, c) +: xs`); match one cons at a time. `x :+ acc`
  (`:+` is snoc) reads as an ambiguous name.
- "needs the {Label} ability" from a helper used in `test.verify`: add an
  ability variable, `(Text ->{g, IO, Exception} a) ->{g, IO, Exception} a`,
  and `{Exception, Label}` to assertion helpers.
- "Unknown term reference" from `io.test`: `add` the scratch term first.
- `Nat` where `Int` expected: Int literals need a sign (`+1700000000`).
- A list where `a ->{g} Unit` expected: `List.foreach` takes the function first.

**Update or merge refused.**
- "some existing definitions would no longer typecheck": see the `update-<branch>`
  temp-branch recipe in `SKILL.md`.
- Changing the shape of types many definitions use: `delete.type.force` plus
  `delete.namespace.force` per dependent namespace, then re-add sources in
  dependency order, `update` after each file. Byte-identical definitions get
  their names back with the same hashes.
- Foreign definitions in your branch's `todo` (unnamed terms) after another
  agent's `update`: `history`, then `delete.namespace.force <their ns>`.
- "the type X has some constructors with missing names, and I can't merge":
  a constructor was moved out of `X.`. Move it back.
- Replacing a namespace whose type changed shape: `delete.namespace.force <ns>`
  then `update` in the same `ucm` block, else old accessors linger.
- Removing a field from an old-style record stops at its leftover accessors
  (`T.f`, `T.f.set`, `T.f.modify`): delete them from the
  `update-<branch>-<hash>.u` file, then `load` and `update` it on the temp branch.
- "Modifying definitions in `lib` is not allowed": definitions are identified by
  content, so your constant `maxStarts = 3` is the same term as a library's
  private `delta = 3`. Inline it or put it in a settings record.
- Changing a type's constructor set (e.g. adding a case to `Rendering`):
  - A file starting with `namespace a.b` that redefines the type pulls in
    dependents under a doubled prefix ("ViewEntry: a.b.ViewEntry / a.b.a.b.ViewEntry").
    Write the file without `namespace`, with fully qualified names.
  - "has type [ViewEntry] but I expected [ViewEntry#u89tf...]": the dependent
    *types* must be in the same file too, or constructors resolve to the old ones.
  - Pattern matches on the type in other namespaces would stop covering every
    case and block `update`. If those namespaces are being rewritten anyway,
    `delete.namespace.force` them first, `update` the type's namespace
    (check `todo` is empty), then add the rewritten sources.

**Location-less "expecting: binding" hiding a name error.** A multi-line `match`
or lambda passed in parentheses can mask "couldn't resolve Failed". Bind it to a
name first and the real error shows. Common constructor and type names (`Failed`,
`Write`, `Change`, `Config`) clash with library ones: qualify or rename.

**Runtime compiler crash, not a type error.** The term typechecks and `update`s,
but evaluating it prints "Sorry - I've encountered a bug in the Unison runtime.
emitSection: the arms of a match yield [3,4] values" (UCM 2.0.1). Seen with an
`if ... then (build a multi-field record inline, after `let`-bound locals) else
(call another function)` inside `codec.run do`. Move the record construction
into its own top-level function so both arms are plain calls. Bisect by
evaluating smaller pieces; don't hunt for a type error.
UCM 2.0 runs optimizer passes by default. If a runtime crash goes away with
`UNISON_OPTIMIZATIONS=none` in UCM's environment, it is an optimizer bug:
work around it and report it upstream with the smallest term that crashes.

**The printer loses something (UCM 2.0.2).** `update` and the export print code and
read it back, and two things don't come back:
- An `if`, `match` or `do` as a field's value in a record prints without
  parentheses: "I found a ',' here". Bind it to a name first.
- `{}` in a type (`Text ->{} Boolean`) is dropped, so a local function or an
  ability's operation that needs it gets another type or hash. Use a top-level
  function.

**"reifyValue: cannot restore value: unknown record schema reference".** A compiled
program can only `Value.load` an anonymous record if it makes one with the same
fields itself. Refer to a sample value, as `suswa.local.e2e.records` does.

**A doc link to a function with a `∀` in an argument** makes the function itself fail to
typecheck when both are in one file. Use backticks.

**Doc parse and link errors.**
- "I was surprised to find a newline here, expecting (": a doc sentence quotes
  a runtime message containing `[3,4]` or similar brackets. Paraphrase it.
- "The name choose is ambiguous": a `{choose}` link that worked while the term
  was in the same scratch file became ambiguous (`Nat.choose`) once the term
  was in the codebase. Qualify it (`{tree.choose}`) or use backticks.
- "its type could be anything": the link names a term that doesn't exist yet.

**Numeric type error.** Add signatures and pick one numeric namespace
(`Nat`, `Int`, `Float`). Confirm conversion functions with `find.all` before
using them.

**Ability mismatch.** Either add the ability to the signature, make the
program a delayed computation (`'{IO, Exception} ()`), or handle it with
`handle ... with ...`. Run effectful code with `run` or `io.test`, not `>`.

**`add` vs `update`.** "Name already exists" means use `update`. If `update`
cannot finish, it writes the affected definitions to a fresh scratch file and
names it: fix that file, then `update` and `todo`.

**Merge conflicts.** A conflicted `merge` writes a file with diff3 markers.
Resolve them in that file, then `update`.

**Doc type mismatch.** Swap `Doc`/`Doc2` (see `syntax-deltas.md`).

**Tests did not rerun.** Expected: results are cached by hash. Only use
`debug.clear-cache` when testing cache behavior.

## Do Not Paper Over

- Do not delete type signatures to silence errors.
- Do not widen abilities casually; effect creep is what signatures expose.
- Search for an existing library function before hand-rolling one.
