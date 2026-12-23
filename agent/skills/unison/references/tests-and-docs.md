# Tests And Docs

## Watches

`> expr` evaluates a pure expression; results are cached by hash.

## Unit Tests

Tests are `test>` watches that produce `[Result]`. Put tests for `foo` under
`foo.tests`.

```unison
test> square.tests.ex1 =
  check (square 4 == 16)
```

Run with `test` or `test namespace`. `test.all` also runs tests under `lib`.
Results are cached by hash, so unchanged tests report "Cached test results";
that is expected.

## Property Tests

```unison
test> natRoundtrip.tests.prop =
  test.verify do
    Each.repeat 100
    n = Random.nat()
    test.ensureEqual (Nat.fromText (Nat.toText n)) (Some n)
```

`test.verify` allows `Random`, `Each`, `Exception`, and `Label` inside the
delayed block while still returning deterministic `[Result]`.

To debug a `test.verify` failure, reproduce its data in a watch:
`> Random.splitmix 7 do gen` (fixed seed). A watch whose generator uses
`{Exception}` needs `catch do ...` around it.

Don't put a `{{ ... }}` block directly above a `test>` watch. With one such test
UCM reports no error but defines `(>)` and `>.doc` instead of the test; with two
it fails with "multiple bindings with the name >". Write `foo.tests.x.doc = {{ ... }}`.

## IO Tests

```unison
myTest : '{IO, Exception} [Result]
myTest _ =
  printLine "hi"
  check (1 == 1)
```

Run with `io.test myTest` or `io.test.all`.

## Documentation Literals

````unison
square.doc : Doc
square.doc =
  {{
  Squares a natural number.

  @signature{square}
  @source{square}

  ```
  square 4
  ```
  }}
````

- `{List.drop}` links a term; `{type List}` links a type.
- `@signature{t}`, `@inlineSignature{t}`, `@source{t}` render code.
- Triple-backtick blocks render source plus evaluated result.
- Double-backtick snippets are typechecked inline code.
- `docs square` displays the signature of `square`, then `square.doc`.
- Link resolution depends on where the target is: `{name}` to a term in the same
  scratch file works, but once the term is in the codebase a short suffix can be
  ambiguous with a library name (`{choose}` vs `Nat.choose`): qualify it or use
  backticks. A link to a term that doesn't exist yet fails ("its type could be
  anything").
- `{some.namespace}` isn't a link; use `''some.namespace''`.
- Don't quote runtime messages containing brackets (`[3,4]`) in doc text; it
  breaks the parse of the doc ("surprised to find a newline here, expecting (").

## Builtins-Only Codebases

`check`, `test.verify`, and `Doc` come from `base`. With only `lib.builtins`
(this repo's projects), build `Result`s directly and use `Doc2`:

```unison
expect : Text -> Boolean -> Result
expect label passed = if passed then Ok label else Fail label

test> square.tests.ex1 = [expect "square 4" (square 4 == 16)]

square.doc : Doc2
square.doc = {{ Squares a natural number. }}
```
