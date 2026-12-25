# Third-party code in this repository

The Apache 2.0 license in `LICENSE` covers this project's own code. It does not
cover the following, which keep their own terms.

## Unison libraries

The Unison projects (`codebase/share.lock`) include the libraries they depend on, as
published on [Unison Share](https://share.unison-lang.org).

| Library | Version | License as declared in the library |
|---|---|---|
| `@unison/base` | 7.20.0 | MIT, Unison Computing and contributors |
| `@unison/http` | 16.1.0 | MIT, Unison Computing and Alvaro Carrasco |
| `@unison/json` | 1.4.2 | none declared |
| `@runarorama/unisodium` | 0.0.1 | none declared |
| `@dfreeman/proscenium` | 0.4.3, changed (see `SuswaChanges` in the project `proscenium`) | none declared |
| `@dfreeman/ink`, in `@dfreeman/proscenium` | 2.0.1, changed (the same) | none declared |
| `@dfreeman/warp` | 1.4.2, changed (see `SuswaChanges` in the project `warp`) | none declared |
| `@unison/internal`, in `@dfreeman/warp` | 0.0.25, changed (the same) | none declared |

## Other files

- The memory prompts (`suswa.turn.viewText`, `suswa.tree.buildPrompt` and what it
  uses) and the way lines are merged in pairs: adapted from
  [VictorTaelin/uniichat](https://github.com/VictorTaelin/uniichat)
  (`prompt.txt`, `Memory.ts`), Apache 2.0. Changed: suswa's names, IDs from content
  hashes, and a merge sees only finer lines of its own messages.
- `agent/skills/okf/scripts/validate.sh`: from
  [fabricioctelles/skills](https://github.com/fabricioctelles/skills), Apache
  2.0 (`LICENSE` next to it).
- `docs/GVP-11476.jpg`: photo GVP-11476 from the Smithsonian
  [Global Volcanism Program](https://volcano.si.edu), © Smithsonian Institution,
  used as fair use under its [terms of use](https://www.si.edu/termsofuse). The
  Apache 2.0 license gives no right to reuse it.

## Downloaded at build or run time, not included

Bazel downloads UCM and the build toolchains. The `serve` targets download model
weights, which have their own licenses (see `MODULE.bazel`), and `serve_nano`
also downloads [ds4](third_party/ds4/README.md).
