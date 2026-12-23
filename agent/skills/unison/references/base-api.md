# Base API Names

Verified against `@unison/base` 7.20.0 with `find.all`/`view`. When a name
fails, run `find.all` and quote the signature; `lib.builtins` names differ.
7.21.0 (UCM 2.0) adds file permissions and FFI callbacks (`io-and-ffi.md`).

## Argument Order Varies

`find.all foreach`:
- `List`, `Array`, `Optional`, `Stream` `.foreach`: function first,
  `List.foreach : (a ->{g} ()) -> [a] ->{g} ()`.
- `Map.foreach : Map k v -> (k ->{e} v ->{e} ()) ->{e} ()` takes the map
  first; `Map.foreach_` takes the function first.
- `List.foreach.flipped : [a] -> (a ->{g} ()) ->{g} ()` takes the list first.
- Needle-first: `Text.splitOnText sep t`, `Text.indexOf needle hay`,
  `Bytes.indexOf needle hay`. `Text.replaceAll : Text -> Text -> Text -> Text`
  (not `replace`).

## Names

- With base installed `lib.builtins` is absent; `IO.forkComp`, `FFI.openDLL`
  etc. don't resolve (see `io-and-ffi.md`).
- `Nat.diff : Nat -> Nat -> Nat` (absolute difference); no `Nat.drop`.
  `Nat.toInt` (no `Int.fromNat`); `Int.negate`.
- `Either.mapRight`, `isLeft`, `isRight`, `toOptional`; no `Either.map`.
- `List.any` (no `List.exists`), `Optional.contains : a -> Optional a -> Boolean`.
- `List.sortBy`, `unsnoc`, `takeWhile`, `replicate n do x` (thunk),
  `range lo hiExclusive`. `sortBy` on `Bytes` compares unsigned
  lexicographically (0xc8 after 0x03).
- `Exception.raiseGeneric : Text -> a ->{Exception} b`.
- `printLine` is `IO.console.printLine`.
- Variants: with base, `Bytes.zlib.decompress : Bytes ->{Exception} Bytes`;
  the `Either Text Bytes` form is `.decompress.impl`. Same for `Text.fromUtf8`
  (`.impl : Bytes -> Either Failure Text`) and `Bytes.fromList.impl : [Nat] -> Bytes`.
- `Bytes.toBase16.text` is lowercase; `Bytes.fromBase16.impl` takes ASCII hex as
  `Bytes` (`Text.toUtf8 t`), returns `Either Text Bytes`, accepts upper case
  and rejects non-hex.

- `TVar.state : TVar s -> (s ->{e} (a, s)) ->{e, STM} a` did not write back
  in 7.20.0 (UCM 2.0.1; probe printed the old value). Fixed in 7.21.0 (probe
  on UCM 2.0.2 printed the new value). On 7.20.0 use `TVar.modify`, or
  `(r, s) = f (TVar.read tv); TVar.write tv s; r`.
- `Universal.compare a b === -1` for strict ordering on `Text`/`Bytes`.
  `Text.contains : Text -> Text -> Boolean`, `Text.endsWith : Text -> Text -> Boolean`
  (suffix first). `List.indexed : [a] -> [(a, Nat)]`, `Map.getOrElse : v -> k -> Map k v -> v`.
- `===` and `test.ensureEqual` on values holding a `Map` or `Set` can fail for
  equal ones built differently; compare `Map.toList`/`Set.toList`. `Map.keys` returns a list.
- `test.verify` takes `'{g, Exception, Each, Random, Label} ()`; reusable law
  code over an ability is `'{A, Exception, Random, Label} ()` with
  `verify : (that ->{g, Exception, Random, Label} ()) ->{g} [Result]`, run with
  `io.test` when `g` is IO. Check that a deliberately broken handler yields a `Result.Fail`.

- `Map.get : k -> Map k v -> Optional v`, `Map.insert : k -> v -> Map k v -> Map k v`,
  `List.at! : Nat -> [a] ->{Abort} a`, `Nat.shiftLeft`/`shiftRight`/`and` (all
  `Nat -> Nat -> Nat`, value first).
- `MVar.modify : MVar a -> (a ->{IO, Exception} (a, b)) ->{IO, Exception} b`
  restores the value if `f` raises, so `MVar.take`/`put` around `catchAll` is a
  fine mutex. It waits for the value; to skip when another thread has it, use
  `MVar.tryTake : MVar a ->{IO} Optional a`. `Threads.fork : '{IO, Exception, Random, Threads} a ->{IO, Threads} '{IO, Exception, Threads} a`
  returns a thunk that awaits the result. `IO.concurrent.sleepMicroseconds : Nat ->{IO, Exception} ()`.
- No `getpid` in base (`find.all getpid`); `sh -c 'echo $PPID'` gives the
  Unison process's pid.

## Random

- `Random.natIn lo hi` / `intIn`: upper-exclusive, error when `hi <= lo`.
- `Random.splitmix : Nat -> '{g, Random} t ->{g} t` runs a generator with a seed.
  `Random.optional : '{g, Random} a ->{g} '{g, Random} Optional a` returns a thunk
  (`Random.optional!` is the non-delayed variant).
- `Random.natUpTo n`, `Random.bytes n`, `Random.oneOf list` ; thunk-taking:
  `Random.text.ofChars (do oneOf chars) n`, `Random.listOf gen lenGen`.
- Write generators as `'{Random} T`, call with `!gen`. `test.verifyWithSeed n do ...`
  gives deterministic data in `io.test`.
- `Each.repeat n` inside a helper under `withScratch` re-runs the rest of
  `withScratch` (including cleanup). Loop with `List.foreach f (List.range 0 n)`.

## Tests

- A `[Result]` named `x.tests.y` is found by `test <ns>` only after `add`;
  transcript typecheck alone runs only `test>` watches.
- `io.test <ns>` can report "No tests available" when the tests sit in a nested
  namespace; run `io.test <full.name>` per test.
- `labeled`/`ensureEqual` don't work inside `Threads.run do ...` (no `{Label}`):
  return the observed values and check them after it.
- `test.verify` nests `labeled "x" do ...`; failures in `io.test` are real.
