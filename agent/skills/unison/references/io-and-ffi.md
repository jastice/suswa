# IO, Builtins And C Calls

Files, processes, hashing, compression, sockets and C libraries. Verified with
UCM 2.0.1 and only `lib.builtins`, on macOS arm64; the 2.0.2 notes below are
marked.

## Check Builtins Before Concluding Something Is Missing

`base` wraps only part of `lib.builtins`, and `lib.builtins` includes a C FFI.
Before deciding Unison can't do something, or reaching for a subprocess, run
`find.all <word>` (it searches `lib.builtins` too), then consider the FFI below.

The `io2` builtins end in `.impl` and return `Either Failure a`. `base` wraps
them as `{IO, Exception}` functions without the suffix.

## What Builtins Have

| Area | Names |
|---|---|
| Hashing | `crypto.hashBytes Sha1 bytes` (other algorithms: `find.all HashAlgorithm`), `crypto.hmacBytes` |
| Compression | `Bytes.zlib.compress`, `Bytes.zlib.decompress : Bytes -> Either Text Bytes` (zlib-wrapped, starts `78 9c`; ignores trailing bytes), `Bytes.gzip.*` |
| Files | `IO.openFile.impl` with `FileMode` `Read`, `Write`, `Append`, `ReadWrite`; `IO.renameFile.impl`, `IO.removeFile.impl`, `IO.fileExists.impl`, `IO.directoryContents.impl`, `IO.createDirectory.impl` |
| Permissions (2.0) | `IO.getFilePermissions.impl : Text ->{IO} Either Failure (Boolean, Boolean, Boolean, Boolean)`, `IO.setFilePermissions.impl`; base 7.21.0 below |
| Processes | `IO.process.start : Text -> [Text] ->{IO} (Handle, Handle, Handle, ProcessHandle)` (stdin, stdout, stderr), `IO.process.call : Text -> [Text] ->{IO} Nat` (exit code), `IO.process.wait`, `exitCode`, `kill` |
| Network | `IO.clientSocket.impl`, `Tls.newClient.impl`, `Tls.handshake.impl`, `Tls.send.impl`, `Tls.receive.impl`. Prefer `@unison/http` over raw sockets. |
| Concurrency | `IO.forkComp` (builtins only; with base use `Threads.run do Threads.parMap f xs`), `MVar`, `TVar` and STM, `Promise` |
| Definition hashes | `Link.Term.toText (termLink name)` gives `"#00bt29…"`, for names already in the codebase |
| C calls | `FFI.openDLL`, `FFI.getDLLSym`, callbacks (2.0), below |

## Base IO Signatures

- `Handle.getBytes` blocks for n bytes or EOF; `Handle.getSomeBytes : Handle -> Nat ->{IO, Exception} Bytes`
  returns what is available (empty at EOF). No `Handle.flush`: after
  `Process.start` use `Handle.setBuffering h NoBuffering` before `putBytes`.
- `FilePath.createDirectory : FilePath ->{IO, Exception} ()` creates parents.
- `IO.concurrent.fork : '{IO} () ->{IO} concurrent.ThreadId` is a free-standing
  thread; `Threads.fork` needs a `Threads.run` scope. A timeout:
  `Threads.run do Threads.timeout (Duration.seconds +30) do f x` (raises Exception),
  but it can't interrupt plain IO; see Cancellation below.
- `Duration.countSeconds : Duration -> Int`. Timing: `Clock.monotonic : '{IO, Exception} Duration`,
  `Duration.- : Duration -> Duration -> Duration`, `Instant.now : '{IO, Exception} Instant`,
  `Duration.between : Instant -> Instant -> Duration`,
  `FilePath.getTimestamp : FilePath ->{IO, Exception} Instant`.
- Reading a file: `IO.FilePath.open : FilePath -> FileMode ->{IO, Exception} Handle`
  (`FileMode.Read`), `Handle.seekTo : Handle -> Nat ->{IO, Exception} ()`,
  `Handle.getBytes`, `Handle.close : Handle ->{IO, Exception} ()`,
  `FilePath.getSize : FilePath ->{IO, Exception} Nat`, `FilePath.exists`,
  `FilePath.isDirectory` (both `FilePath ->{IO, Exception} Boolean`). A short
  `getBytes` result means EOF. There is no positional read: seek plus
  `getBytes` on a fresh handle.
- `IO.ref.modify : Ref {IO} a -> (a -> a) ->{IO} ()`; a `Ref {IO} a` works as a
  record field.
- `IO.getArgs : '{IO, Exception} [Text]`. After `compile term path` (through
  `transcript-io`) the program runs without the codebase:
  `ucm run.compiled path.uc args`. `bundle term path` (2.0) instead writes a
  standalone executable that needs no UCM (`ucm-workflows.md`).
- Base 7.21.0 (not in this repo's projects yet):
  `IO.FilePath.getPermissions : FilePath ->{IO, Exception} Permissions`,
  `IO.FilePath.setPermissions : FilePath -> Permissions ->{IO, Exception} ()`,
  `Permissions.Permissions readable writable executable searchable` (Booleans,
  with `.set`/`.modify`). On POSIX, get is `access(2)` for the current user
  and set changes only the owner bits; on Windows only `writable` (the
  read-only attribute) can be set. Full mode bits still need `chmod` via FFI.

## Cancellation And Timeouts

`Threads` cancellation is cooperative (probed on base 7.20.0, UCM 2.0.2):

- A thread is interrupted only inside `Threads.cancellable` operations such as
  `Threads.sleep` and HTTP reads. `Threads.timeout` of 100 ms around a 1 s
  `IO.concurrent.sleepMicroseconds` returned after 1 s, and raised although the
  work had finished. Check deadlines between steps instead, and use
  `Threads.sleep` in loops: a forked loop on `sleepMicroseconds` makes
  `Threads.run` hang.
- `IO.concurrent.kill` on a thread from `IO.concurrent.fork` does stop one that
  computes, at once, also in a loop that does nothing else (measured: interpreter,
  `run.compiled`; not with the JIT).
- Cancelling a thread skips the release step of `Exception.bracket`. If release
  must happen, give the bracket its own `Threads.run` inside, or keep its body
  in plain IO and tell it to stop.
- After a SIGKILL nothing is released, so lock files need a recovery path at start.
- `FilePath.getTimestamp` rounds to the nearest second, so a new file can look
  up to half a second in the future. Don't rely on it for short ages.

## Child Processes

- `Process.kill` stops one process, not those it started, and children survive
  when the program is killed. For a tree, start it through a `sh` with `set -m`
  that kills its process group when its stdin closes (`suswa.local.ModelServer`).
- Children inherit open sockets, a listening one included, and keep the port
  after the parent is gone. Close descriptors above 2 in the child's script.
- The UCM launcher doesn't pass signals on, and a `unison_binary` launcher isn't
  the server process: killing its pid leaves the program running.

## Moving Code Between Programs

`Code.lookup` over the closure of `Value.dependencies (Value.value f)`, then
`Code.serialize`; the receiver uses `Code.cache_`, then `Value.load`. This works
in compiled programs (`suswa.local.swap`).

- Use `Code.serialize 3`. Version 4 crashes on code that matches a record or
  reads `r@x` ("record pattern matching not supported in V4 codec", UCM 2.0.2).
- Skip builtins (links starting with `##`): some can't be serialized.
- Code from someone else: `Code.validateLinks` (hashes), then `Code.cache_`, then
  `Value.validateSandboxed []` before `Value.load`. The last also finds effects
  hidden with `unsafe.coerceAbilities`, and C calls. The types don't.
- A `>` watch can do IO the same way, so typechecking a file isn't safe either
  (`suswa.code.internal.script` puts UCM in a sandbox).
- `Value.load` doesn't check types. Compare `typeLink`/`termLink` hashes first.

## What They Lack

- No exclusive create (`O_EXCL`), `fsync`, `link`, `flock`, `setEnv`, or
  group/other permission bits.
- `IO.createDirectory.impl` succeeds when the directory already exists, so it
  can't serve as a lock. `IO.renameFile.impl` replaces its target.
- `IO.process.start` takes no working directory or environment. Pass them as
  arguments: `git -C dir …`, `env K=V cmd …`.

Get missing syscalls through the FFI. A subprocess also works:
`IO.process.call "sh" ["-c", "set -C; : > \"$1\"", "sh", path]` is an exclusive
create (exit 0 created it, 1 it already existed).

## Calling C

```unison
cstr : Bytes ->{IO, Exception} PinnedByteArray {IO}
cstr bs =
  n = Bytes.size bs
  arr = IO.pinnedByteArray (n Nat.+ 1)
  m = PinnedByteArray.cast arr
  go i =
    if Nat.lt i n then
      match Bytes.at i bs with
        Some b -> MutableByteArray.write8 m i b
        None -> ()
      go (i Nat.+ 1)
    else ()
  go 0
  MutableByteArray.write8 m n 0
  arr

-- Some fd, or None if the file exists. The caller closes the fd.
createExclusive : Text ->{IO, Exception} Optional Int
createExclusive path =
  libc = FFI.openDLL "/usr/lib/libSystem.B.dylib"
  open = FFI.getDLLSym libc "open" (FFI.arr FFI.pinnedByteArray (FFI.arr FFI.int32 (FFI.baseIO FFI.int32 FFI.int32)))
  fchmod = FFI.getDLLSym libc "fchmod" (FFI.arr FFI.int32 (FFI.baseIO FFI.int32 FFI.int32))
  -- O_WRONLY|O_CREAT|O_EXCL: 0x1|0x200|0x800 on macOS, 0x1|0x40|0x80 on Linux
  fd = open (cstr (Text.toUtf8 path)) +2561 +0
  if Int.lt fd +0 then None
  else
    _ = fchmod fd +420
    Some fd
```

- A spec spells out the C signature: `FFI.arr a (FFI.arr b (FFI.baseIO c r))`
  is `(a, b, c) -> r` in `{IO}`. A function with no arguments is
  `FFI.baseIO FFI.void r`, called as `f ()`. Types: `int8`…`int64`,
  `uint8`…`uint64`, `float`, `double`, `ptr`, `pinnedByteArray`, `void`.
- C strings are NUL-terminated pinned byte arrays (`cstr` above).
- Read through pointers with `FFI.Ptr.Int32.get (FFI.Ptr.cast p)` and so on.
  errno is `__error()` on macOS and `__errno_location()` on glibc.
- **Variadic functions** (`open`, `fcntl`, `printf`): on Apple arm64 their
  variadic arguments go on the stack, so a fixed-argument spec loses them.
  `open(path, O_CREAT|O_EXCL, 0600)` this way created a file with mode `000`.
  Pass only the fixed arguments that matter and follow with a non-variadic
  call, as `fchmod` does above.
- **Platform differences:** the libc path (`libc.so.6` on Linux), flag
  constants, the errno accessor and type widths (`mode_t` is 16 bits on macOS,
  32 on Linux) all differ. Keep them in one module.
- Prefer checking state (`IO.fileExists.impl`) to reading errno for control
  flow; the runtime may run other code on the same OS thread between calls.
- A wrong spec or pointer crashes the whole process. Keep the binding small.
- **With `@unison/base` installed** (and no `lib.builtins` in the project) the
  builtin names above don't resolve. Base's equivalents: `FFI.DLL.open (FilePath p)`,
  `FFI.DLL.getSymbol dll name spec`, `FFI.Spec.fnIO0`..`fnIO10` (e.g.
  `fnIO2 FFI.Type.pinnedByteArray FFI.Type.int32 FFI.Type.int32`),
  `IO.Raw.pinnedByteArray n`, `Pinned.slice 0 n pinned` and
  `mutable.ByteArray.writeBytes arr offset bytes` (NUL-terminate C strings
  yourself), `IO.console.printLine`. Base `Ptr` has get/set/getAt/setAt and
  `cast` but no pointer arithmetic; `Pinned.contents : Pinned g -> Ptr Nat8`,
  so writing from an offset means copying the remainder. A symbol lookup such
  as `getSymbol dll "__error" (fnIO0 FFI.Type.ptr)` needs a type annotation
  (`'{IO} Ptr Int32`) before `FFI.Ptr.Int32.get`. Verified: `open`, `fchmod`, `write`,
  `fsync`, `close`, `link` work both under `run` and as a compiled program
  (`bazel run` of a `unison_binary`) on macOS arm64.
- Verified under `run` in UCM. Check the deployed form (`compile`, then
  `ucm run.compiled`) and the target OS before relying on it.
- **Callbacks (UCM 2.0)**: a Unison function can be passed to C as a function
  pointer. Builtins (2.0.2, `find.all Callback`):
  `FFI.functionPtr : Spec a -> FFI.Type (Func a)` (the argument type in a
  spec), `FFI.newCallback : Spec a -> a ->{IO} Func a`,
  `FFI.freeCallback : Func a ->{IO} ()`. The builtin type is `FFI.Func`. 2.0.0
  and 2.0.1 renamed it `FFI.FunctionPtr`; 2.0.2 reverted the rename. Base
  7.21.0 still calls it `FFI.FunctionPtr`, with
  `FFI.FunctionPtr.newCallback`/`freeCallback`. Its
  `FFI.FunctionPtr.newCallback.example` shows the shape:
  `inc = newCallback (baseIO uint32 uint32) Nat.increment`, pass `inc`,
  then `freeCallback inc`. Not yet run in this repo: the example needs its own
  test DLL.
- Share libraries built on the FFI: `@runarorama/unisodium` (libsodium).

## Processes And Files With `base`

- `(_, out, _, p) = IO.Process.start "sh" ["-c", cmd]` (capital `P`), then
  `IO.Handle.getAllText out` (read stderr too) and `IO.Process.wait p`. No
  cwd or env: `git -C dir`, `env K=V git ...`, stdin via `< file`.
- `IO.FilePath.writeFile` / `writeFileUtf8`; constructor `FilePath`.
  `FilePath.createTempDirectory (FilePath prefix)` makes a dir under `$TMPDIR`.
  `FilePath.directoryContents.texts` returns bare names including `.` and `..`.
- Shared counter across `Threads.parMap` workers: `r = IO.ref 0`, then
  `ref.atomically r (n -> (n Nat.+ 1, n))`.
- `catch : '{g, Exception} a ->{g} Either Failure a` works with `g` including
  IO, so cleanup-and-reraise is `catch` plus `Exception.raise`.
- An IO test can be `'{IO, Exception} [Result]`; `io.test` runs it, so setup
  can sit outside `test.verify`.

## Probing Builtins Without `base`

- There's no `printLine` without `base`. Return values with
  `bug (a, b, c)`: `run` shows the value in its crash report.
- A transcript's `unison` block is only typechecked, but `run` can execute a
  term from it, so a probe adds no definitions (it needs `transcript-io`).
- Names differ from `base`: comparisons are `Nat.lt`, `Nat.gt`, `Nat.eq`,
  `Int.lt` (there is no `Nat.<`); byte append is `Bytes.++` (no
  `Bytes.append`). Find them with `find.all`.
