# Syntax Deltas

Small, typechecked examples of where Unison differs from Haskell/Scala priors.

## Core Shape

```unison
square : Nat -> Nat
square n =
  use Nat *
  n * n

> square 4
```

- Signatures precede definitions; application is whitespace-separated.
- Blocks are indentation-based; the last expression is the result.
- Lambdas: `x -> ...`, `(acc a -> ...)`. Lists `[a]`, tuples `(a, b)`.
- `---` at line start is a fold: UCM ignores everything below it silently (not
  for headings; use `--`).

## Priors To Distrust

- No `::`; list cons is `+:` (snoc is `:+`).
- No `where` or `let ... in`; bind locals as indented lines in the block.
- Operators are namespaced, not typeclass-polymorphic (`Nat.+`, `Float./`).
  They are infix: write `a Nat.+ b` or `use Nat +` then `a + b`. To pass or
  apply one as a function, parenthesize it: `(Bytes.++) a b`.
- `termLink name` and `typeLink Name` are literals of type `Link.Term` and
  `Link.Type`; `Link.Term.toText` gives the definition's hash. The name must
  already be in the codebase, not only in the scratch file.
- `Nat` subtraction `Nat.-` truncates at 0. There is no `Nat.drop`; use
  `Nat.diff` (absolute difference) or `if a > b then a - b else 0`.
- Int literals need a sign (`+5`, `-5`); a bare `5` is a `Nat`.
- No `\u` or `é`-style escapes in Text literals; write the character.
- Lambdas cannot destructure: `(m (n, v) -> ...)` fails; use `(cases m, (n, v) -> ...)`
  or a named function. Parenthesize a cons pattern: `(a +: (b +: rest))`.
- A multi-line lambda argument (`f (x -> ...)` over several lines, or `do` alone
  on a line) often fails with location-less "expecting binding"; name the
  function or thunk first. A `|>` continued on a more-indented line fails
  ("surprised to find a |>"); bind intermediates. Constructor args that are
  multi-line list literals fail; bind the lists first. A non-`()` statement
  needs `_ = expr`.
- A match arm whose body is another `match`: the outer `_ ->` must sit at the
  outer arms' indentation or it joins the inner match.
- `with` is reserved (`GitStore.with` fails; use `using`). A file-level
  `use Text ++` makes every `++` Text's; write `List.++` for lists.
- Inside `namespace a.b`, `test> a.b.c = ...` is named `a.b.a.b.c`; write `test> c`.
- Doc links: a type or ability needs `{type MemStore}`; a link to a term in the
  file's own namespace being redefined, or to a type defined later, fails (use
  backticks). Types named like library types (`Body` vs `lib.unison_http_*.Body`)
  clash once the library is installed; pick distinctive names. A new bare name
  like `isLeft` can shadow `Either.isLeft` project-wide; likewise a name merged
  in from another branch (`at2` vs `Tuple.at2`: "The name at2 is ambiguous").
  Qualify, or put `use Tuple at1 at2` at the top of the file.
- `a === b ++ c` parses as `(a === b) ++ c`; parenthesize. In patterns write the
  bare `+:`, not `List.+:`.
- A type variable in a local signature is the outer function's if the names
  match; use a fresh name.
- No `;` between `cases` alternatives on one line.
- Structural types have no `==` for mixed use: `use Universal ==` fails to
  resolve for `Nat`; use `===`/`!==` (`Universal.eq`) or `Nat.eq`, `Nat.gteq`.
- Old-style records (`type T = { a : A }`, deprecated in 2.0, see Records
  below): constructor lives at `T.T a b` (not `T a b`), also inside the type's
  namespace. Generated: accessors `T.a`, `.set`, `.modify`. A field can't be
  called `doc` if the type has a doc (both are `T.doc`).
- A `namespace a.b` first line in a scratch file lets definitions and watches
  use short names, but the file's types become `a.b.T`. A second file under
  `namespace a.b.tests` still needs `use a.b`.
- `x +: xs` is a valid `match` pattern; match one cons per pattern.
- Unison has no private names or visibility.

## Records (UCM 2.0)

Anonymous records are structural types. Their syntax has no counterpart in
other languages: `:` between field and value, `@` for access.

```unison
pt : { x : Float, y : Float }
pt = { x : 1.0, y : 2.0 }

-- @x on the right of an update is the old field value
moved : { x : Float, y : Float }
moved = pt@{ x : @x Float.+ @y, y : 14.0 }

sum3 : { x : Nat, y : Nat, z : Nat } -> Nat
sum3 = cases
  { x : x, y : y, z : z } -> x Nat.+ y Nat.+ z

type Person = Person { name : Text, age : Nat }

nameOf : Person -> Text
nameOf = cases Person r -> r@name

> moved@x
> { person : { name : "Ann" } }@person@name
```

- Access `r@field`, nested `r@a@b`. Update `r@{ f : v }` may name only some
  fields.
- Field order doesn't matter: UCM prints fields sorted (`{x: Float, y: Float}`),
  and `{ y : 1, x : 2 } === { x : 2, y : 1 }` (`==` is ambiguous with base).
- A nominal record is a type whose one constructor takes a record:
  `type Person = Person { ... }`. Its constructor is
  `Person.Person : {age: Nat, name: Text} -> Person`, and no accessors are
  generated: match (`cases Person r -> r@name`) or destructure
  (`(Person r) = p`).
- Record types in signatures are open: `f : { x : Nat } -> Nat` also takes
  `{ x : 5, y : 6 }`. A missing field is an error that shows the row
  (`{x: Nat, y: Nat | _rest13}`). `getX r = r@x` is inferred and printed as
  `{x: t} -> t`.
- `type T = { a : A }` still works and still generates `T.a`, `.set`,
  `.modify`, but is deprecated. Use it only for code that already does.

## Use Clauses

`use path a b` brings `path.a` and `path.b` into lexical scope; `use path`
alone brings in everything under `path`.

```unison
area : Float -> Float
area r =
  use Float * /
  3.14159 * r * r
```

For "ambiguous name" errors, add a precise `use` near the definition or fully
qualify the name; confirm the intended one with `find.all`.

## Abilities

Abilities are typed effects: `Input ->{Ability} Output`. A delayed computation
has a leading quote, e.g. `'{IO, Exception} ()`.

```unison
unique ability Inbox where
  read : Nat

decideWithInbox : '{Inbox} Nat
decideWithInbox _ =
  use Nat + *
  n = read
  n * 2 + 1
```

- Declare with `unique ability` or `structural ability`.
- Provide a handler with `handle ... with ...`.
- State handler: top-level `handler : S -> Request {A} a -> (a, S)` recursing
  with `handle resume x with handler s2`; a thunk `'{A, g} a` runs as
  `handle thunk() with handler s0`, other abilities pass through.
- Trap: in `handle resume (A.op o) with impl` the argument is evaluated inside
  the `handle`, so a handler re-performing its own ability catches its own
  request and loops forever (100% CPU, transcript tool hangs). Bind first:
  `r = A.op o` then `handle resume r with impl`. Calls to plain functions are fine.
- `Throw Text` for decoders: `Throw.throw msg`, `Throw.toEither thunk`;
  `Either.toThrow : Either e a ->{Throw e} a`, `Optional.orThrow : e -> Optional a ->{Throw e} a`
  (no `Optional.toThrow`).
- A body that calls `{IO}`, `{Exception}`, `{Random}`, etc. must declare or
  handle that ability.

## Doc vs Doc2

`{{ ... }}` literals are `Doc` when `base` is installed and `Doc2` with only
`lib.builtins`. Check `ls lib` to see which applies. Syntax is in
`tests-and-docs.md`.
