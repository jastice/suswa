---
type: Report
title: "Program benchmark"
description: "How well models write Unison programs for the run tool: setup, results of 2026-12-24 and open questions."
tags: [local, benchmark, models]
---

# How well models write programs

The agent does most things by writing a Unison program for `run`
([Code](/CONTRACT-4L.md#code)). This is how well models do that, measured on
2026-12-24 on an Apple M5 Max with 128 GB.

## Setup

`suswa.local.e2e.programs` starts the real service with a model and asks it
twelve questions, one turn each, in one chat. They are in
`suswa.local.e2e.programs.questions`, and the made-up notes they are about in
`programs.notes`. Ten need a calculation, a lookup or both. The other two ask to
keep a note, and for the last day of a long journal.

```sh
bazel test //:local_programs_test --nocache_test_results --test_output=all       # Glimmer
bazel test //:local_programs_nano_test --nocache_test_results --test_output=all  # Nano
```

- **First tries that ran**: questions whose first program compiled and ended
  without an error. A program that suswa rewrote to make it compile counts.
- **Programs that ran**: the same for all programs. A first program that only
  looks something up counts, so more programs than questions isn't a fault.
- **Right answers**: the answer has the expected words and numbers in it. It isn't
  checked that a program calculated them.

**Reasoning effort** was `low`, the service's default (`SUSWA_EFFORT`), for both
local models. It is sent as `reasoning_effort`; whether each model server acts on
it wasn't checked. The Claude subagents were given no effort of their own, and
which one they ran at wasn't recorded.

The test fails if fewer than half of the first tries run. It prints every
program that failed, with the error.

## Results

| Model | Version | First tries that ran | Programs that ran | Right answers | Time |
|---|---|---|---|---|---|
| Glimmer | before | 4 of 10 | 16 of 35 | 10 of 10 | 413 s |
| Glimmer | `b546d44` | 9 of 12 | 18 of 26 | 12 of 12 | 233 s |
| Nano | before | 6 of 10 | 11 of 17 | 10 of 10 | 299 s |
| Nano | just before `b546d44` | 8 of 12 | 24 of 35 | 12 of 12 | 416 s |
| Sonnet 5.5, as a subagent | `b546d44` | 12 of 12 | 16 of 17 | 12 of 12 | |
| Haiku 5.5, as a subagent | `b546d44` | 12 of 12 | 16 of 16 | 12 of 12 | |

"Before" is `39036f6` with the test added: five tools, a `main` of type `Text`, and
nothing rewritten. It had the first ten questions only. Nano's later run lacks one
line of the instructions, on calculating with an `Optional`.

Each row is one run. Glimmer had 6 of 10 first tries in three runs of versions in
between, with 13 of 25, 14 of 26 and 15 of 22 programs that ran. So a difference
of one or two means nothing.

### Repairs

Both local models repaired every program that failed, or found another way, before
they answered. No turn was given up.

| Model | Questions with a failure | Most programs for one question | What failed |
|---|---|---|---|
| Glimmer | 5 of 12 | 6 | 7 didn't compile, 1 never ended |
| Nano | 4 of 12 | 11, in 107 s | 11 didn't compile |

- Glimmer's worst were questions with several steps: Fibonacci numbers, Roman
  numerals, adding up a note's entries.
- Nano spent its time on two questions, 11 programs on the expenses and 7 on
  mean and median. It made some mistakes twice in a row, such as a tuple
  pattern without `cases`.
- What is left after the rewriting is mostly wrong types, such as calculating
  with an `Optional`, and grammar that isn't rewritten, such as list
  comprehensions and `cases x` for `match x with`.

### The Claude models

They ran as subagents of Claude Code, not in the service. A small program gave
them the real `run` tool (`suswa.code.tool`) over the same notes, with an empty
memory. They got the service's instructions and the questions as files. Each
wrote its first program for all twelve questions before it ran any, so that no
first try could learn from an error. This was checked in the log of the runs.

This differs from the service, so compare with care:

- All first programs were written together, not in a growing chat.
- Claude Code's own context has general advice on Unison in it.
- Their effort isn't known, and may have been higher than `low`.
- Their times aren't comparable.

Neither needed anything rewritten. Sonnet's one failure was `Nat.drop`, which
doesn't exist. Haiku read the expenses and typed the numbers into its next
program, which the check for right answers doesn't notice.

To run them in the service instead, give `suswa.local.e2e.programs` an env file
with `SUSWA_MODEL`, `SUSWA_MODEL_API=anthropic`, `SUSWA_MODEL_URL` and a key.

## What it means

The instructions are enough for a model that follows them. What the local models
lack is Unison itself.

## Open questions

- Whether a higher effort gives the local models more first tries that run, and
  whether that is worth the time.
- Twelve questions, one run each, are too few to see small improvements. First,
  more questions, with some kept aside, and several runs of each.
- A check that a program calculated the answer.
- Ways to improve, cheapest first: examples for what still fails, rewriting more,
  better errors, a grammar for decoding if the model servers take one, and
  fine-tuning a local model.
