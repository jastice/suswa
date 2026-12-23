# Share Lookup

## From UCM (2.0+)

UCM reads Share directly, and these commands are allowed in the MCP server's
`transcript-read-only` tool. Prefer them to the HTTP API.

| Command | Does |
|---|---|
| `share.search List.map` | terms and types by name, across Share |
| `share.search [a] -> Nat` | terms by type (no leading `:`) |
| `share.search parse in @unison/json` | within one project (`in @user`: one user) |
| `share.search @unison` | users, orgs and projects |
| `share.project-search http` | projects and libraries |
| `share.source @unison/base:data.List.map` | source of a definition |
| `share.docs @unison/base:data.List.size` | signature, then docs |
| `share.render @user/project` | the project's README (`:name` renders a doc) |
| `share.releases @unison/base` | releases with dates, newest first |
| `share.releases.detail @unison/base/releases/7.21.0` | release notes |

- Names are full paths inside the project, as `share.search` prints them
  (`data.List.map`, not `List.map`). Each hit names its release:
  `(in @unison/base/releases/7.21.0)`.
- Without a release they read the latest release, or the default branch if
  there is none. `@user/project/releases/1.2.3:name` or
  `@user/project/branch:name` picks another.
- In transcripts (so also the MCP server), numbered arguments fail
  (`share.docs 1`: "can't accept a numbered argument"), though the search
  output suggests them. Use the full path.
- Read a library's release notes (`share.releases.detail`) before an
  `upgrade`.

## HTTP API

`share.unison-lang.org` is a JavaScript SPA; do not scrape it. For scripts,
use the unauthenticated, read-only JSON API at:

```text
https://api.unison-lang.org
```

## Common Endpoints

Project metadata:

```text
GET /users/{owner}/projects/{slug}
```

Releases:

```text
GET /users/{owner}/projects/{slug}/releases
```

Browse a release namespace:

```text
GET /users/{owner}/projects/{slug}/releases/{version}/browse
GET /users/{owner}/projects/{slug}/releases/{version}/browse?relativeTo=IO
```

Find inside one release:

```text
GET /users/{owner}/projects/{slug}/releases/{version}/find?query=Process.start&limit=20
```

Get a definition by fully qualified name:

```text
GET /users/{owner}/projects/{slug}/releases/{version}/definitions/by-name/{fully.qualified.name}
```

Search definitions across Share:

```text
GET /search-definitions?query=EventStream&limit=20
```

Search projects:

```text
GET /search?query=http
```

## Practical Commands

```bash
curl -s https://api.unison-lang.org/users/unison/projects/base/releases \
  | jq -r '.items[] | "\(.version)\t\(.createdAt)"'
```

```bash
curl -s "https://api.unison-lang.org/users/unison/projects/base/releases/7.16.0/find?query=Process.start&limit=20"
```

The `signature` field in definition responses is a structured token array. Reconstruct readable text with `.map(t => t.segment).join("")` or the equivalent in `jq`.

## Pitfalls

- Owner is part of the URL: `@unison/base` becomes `/users/unison/projects/base`.
- Project `updatedAt` is metadata freshness, not necessarily latest release freshness. Check releases.
- Hashes may be prefixed with `#` or `##`; do not strip them for UCM use.
- Use UCM (`share.source`, `lib.install`) for source bodies, transitive
  dependencies, or writes.
