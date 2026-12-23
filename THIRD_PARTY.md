# Third-party code in this repository

The Apache 2.0 license in `LICENSE` covers this project's own code. It does not
cover the following, which keep their own terms.

## Unison libraries in `codebase/`

The Unison codebase stores the libraries the project depends on, as published on
[Unison Share](https://share.unison-lang.org).

| Library | Version | License as declared in the library |
|---|---|---|
| `@unison/base` | 7.20.0 | MIT, Unison Computing and contributors |
| `@unison/http` | 16.1.0 | MIT, Unison Computing and Alvaro Carrasco |
| `@unison/json` | 1.4.2 | none declared |
| `@runarorama/unisodium` | 0.0.1 | none declared |

## Other files

- `agent/skills/okf/scripts/validate.sh`: from
  [fabricioctelles/skills](https://github.com/fabricioctelles/skills), Apache
  2.0 (`LICENSE` next to it).

## Downloaded at build or run time, not included

Bazel downloads UCM and the build toolchains. The `serve` targets download model
weights, which have their own licenses (see `MODULE.bazel`), and `serve_nano`
also downloads [ds4](third_party/ds4/README.md).
