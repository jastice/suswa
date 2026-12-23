---
name: okf
description: Use when adding, editing, or reorganizing notes in this repo's docs/ directory, an Open Knowledge Format (OKF) bundle of markdown design documents.
---

# OKF Notes In docs/

`docs/` is an [OKF](https://okf.md/) v0.2 bundle: plain markdown, one
concept per file, YAML frontmatter. Keep it conformant.

## Concept Files

Every `.md` file except `index.md` and `log.md` starts with:

```markdown
---
type: Design
title: "Local service"
description: "What the local service does and how it is configured."
tags: [local, service]
---
```

- `type` is required. Reuse the existing values: `Thesis`, `Spec`, `Plan`,
  `Design`, `Discussion Notes`, `Brainstorm`, `Product Concept`, `Post`.
  Add a new one only when none fits.
- `title`, `description` (one sentence), and `tags` are expected here.
- Keep frontmatter fields you don't recognize.

## Links

Use markdown links, not `[[wikilinks]]`. Within the bundle, prefer
bundle-absolute paths: `[Local service](/CONTRACT-4L.md)`.
Links out of the bundle are relative: `[rules_unison](../rules_unison/)`.
Broken links are allowed; they mark notes not written yet.

## index.md And log.md

- `index.md` is the only file with optional root frontmatter (`okf_version`,
  `title`, `description`). Its body is `## Section` headings with entries
  `- [Title](/file.md) - description`. Add every new note to it, using the
  note's own `description`.
- `log.md` has no frontmatter: `# Update Log`, then `## YYYY-MM-DD` headings,
  newest first, with bullets like `- **Update**: what changed`.
  Add an entry when you add, move, or substantially rewrite notes.

## Validate

```sh
bazel test //docs:okf_test
```

or directly: `agent/skills/okf/scripts/validate.sh docs`.
