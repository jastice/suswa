# ds4 with Mistral 5 Nano

[ds4](https://github.com/antirez/ds4) (DwarfStar) runs a few chosen models on
Metal. The engine and the weights are Bazel dependencies, both pinned by SHA-256 in
`MODULE.bazel`. Needs an M4 or later and Xcode.

```sh
bazel run //third_party/ds4:serve_nano   # server on 127.0.0.1:8001
bazel run //third_party/ds4:chat_nano    # command line chat
```

The first run downloads the weights, 54.5 GiB. Arguments after `--` go to ds4 and
win over the defaults in `run.sh`, for example
`bazel run //third_party/ds4:serve_nano -- --ctx 1000000`.

For suswa on this model, `bazel run //:serve_nano` is enough. It
starts and stops the server itself.

- **Engine.** `ds4.BUILD` runs ds4's Makefile with rules_foreign_cc. The same inputs give
  the same bytes, so the disk cache can restore the programs. The compiler isn't an
  input (see `ds4.BUILD`).
- **Weights.** Bazel keeps them in its repository cache, shared by all checkouts.
  A download that breaks off starts again. To use a copy you already have, name its
  folder once: `bazel fetch --distdir=<folder> @mistral5_nano_gguf//file`. The file
  name must be the one in the URL.
- **Saved prompts.** The server keeps prompt prefixes in `~/.cache/ds4/kv-nano`
  (32 GB at most), so they survive a restart. They hold the text of conversations.

## Moving the pin

1. Set the new commit in `url` and `strip_prefix` in `MODULE.bazel` and remove
   `sha256`. Bazel prints the new one.
2. Compare the `ds4-server` rule in the new Makefile with the sources that
   `ds4.BUILD` lists.
3. Run `bazel test //:local_nano_test --test_output=all`.
