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
  checked that a program calculated them. [Some checks are loose](#tasks).

**Reasoning effort** of the local models was `low` where nothing else is said. That
was the service's default (`SUSWA_EFFORT`) at the time. It is `medium` since these
results, so to repeat the runs at `low`, add `--test_env=SUSWA_EFFORT=low`.
`muse-inference` puts it in Glimmer's prompt. Whether ds4 acts on it wasn't checked.
The Claude subagents were given none; they most likely ran at `medium`.

The test fails if fewer than half of the first tries run. It prints every
program that failed, with the error.

## Tasks

Shortened; the exact wording is in `programs.questions`. The runs from before had
the first ten only.

| # | Task | The answer must contain |
|---|---|---|
| 1 | In one program: the sum of the cubes of all primes below 100, and a search of the notes for passport, visa, ferry, bicycle and tomatoes. Tell the sum and the heading of each note found | 4696450, Ferry, Bicycle, Tomatoes |
| 2 | In one program: the sum of the first 25 Fibonacci numbers, and how many notes a search finds for ferry, visa and garden | 121392 |
| 3 | The first 12 primes, their sum and the sum of their squares | 197, 4727 |
| 4 | The expenses in May by category, from the note | 148, 184, 38 |
| 5 | The days from 2027-01-01 until the visa for Uganda ends | 77 |
| 6 | Mean, median and standard deviation of 4, 8, 15, 16, 23 and 42, to two digits | 18, 15.5 |
| 7 | How often each word occurs in a sentence, the most frequent first | the, 4 |
| 8 | 1000 euros at 3.5 percent compound interest, after each of the first 8 years | 1316.8 |
| 9 | 4, 9, 14, 40, 90 and 1994 as Roman numerals | MCMXCIV |
| 10 | Which of level, river, Anna, noon, table and Otto are palindromes, sorted, each with its length | level, noon |
| 11 | Note for later that a sister is allergic to walnuts | alnut |
| 12 | What the last day of a long journal says | ighthouse, 400 |

Numbers may have separators for thousands, and the table's a decimal comma.

The checks only look for these texts anywhere in the answer, so an answer can pass
that is partly wrong or missing something:

- 1 doesn't check the heading of the note on the visa and the passport.
- 2 doesn't check how many notes were found.
- 3 doesn't check the list of primes.
- 6 doesn't check the standard deviation.
- 7 checks one word of the sentence, and not the order.
- 8 checks the last year only.
- 9 checks 1994 only.
- 10 passes without Anna and Otto, with words that aren't palindromes, and without
  the lengths or the order.
- Short texts such as `4`, `18`, `38` and `the` can be there for another reason.

Whether the note of 11 was kept is counted apart, from the calls that ran. Neither
that nor a wrong answer fails the test; both are only printed.

So 12 of 12 right means that no answer lacked these texts, not that every part of
every answer was right.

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

### Effort

Glimmer at three levels, two runs each, in turn, on `075870e`:

| Effort | First tries that ran | Programs that ran | Right answers | Time |
|---|---|---|---|---|
| `low` | 8 and 7 of 12 | 17 of 26, 16 of 25 | 12 of 12 | 319 s, 224 s |
| `medium` | 11 and 10 of 12 | 22 of 27, 19 of 25 | 12 of 12 | 326 s, 307 s |
| `high` | 12 and 9 of 12 | 24 of 27, 34 of 45 | 12 of 12 | 567 s, 633 s |

- `medium` had more first tries that ran than `low` in both runs, 21 of 24 against
  15, for about a sixth more time. It needs about as many programs in all, since a
  few questions still take several.
- `high` had as many first tries that ran as `medium`, and took about twice as long.
  Once a program failed it could go on for long: 12 programs for the table of
  interest, 227 s for mean and median.
- The model wrote roughly 5,000 tokens in a run at `low`, 9,000 at `medium` and
  15,000 at `high`.
- Other builds ran on the machine at times, so the times are rough.

### The Claude models

They ran as subagents of Claude Code, not in the service. A small program gave
them the real `run` tool (`suswa.code.tool`) over the same notes, with an empty
memory. They got the service's instructions and the questions as files. Each
wrote its first program for all twelve questions before it ran any, so that no
first try could learn from an error. This was checked in the log of the runs.

This differs from the service, so compare with care:

- All first programs were written together, not in a growing chat.
- Claude Code's own context has general advice on Unison in it.
- Their effort was most likely `medium`, against `low` for the local models in the
  table above. [Effort](#effort) has Glimmer at `medium`.
- Their times aren't comparable.

Neither needed anything rewritten. Sonnet's one failure was `Nat.drop`, which
doesn't exist. Haiku read the expenses and typed the numbers into its next
program, which the check for right answers doesn't notice.

To run them in the service instead, give `suswa.local.e2e.programs` an env file
with `SUSWA_MODEL`, `SUSWA_MODEL_API=anthropic`, `SUSWA_MODEL_URL` and a key.

## What it means

The instructions are enough for a model that follows them. Part of what the local
models lacked was thought: at `medium` Glimmer's first tries come close to those of
the Claude models. The rest is Unison itself, mostly in questions with several
steps.

## Open questions

- What `medium` does to summaries. The default applies to them too, and their
  quality and time weren't looked at.
- Nano at a higher effort.
- Twelve questions, a run or two each, are too few to see small improvements. First,
  more questions, with some kept aside, and several runs of each.
- Checks of every part of an answer, and that a program calculated it.
- Ways to improve, cheapest first: examples for what still fails, rewriting more,
  better errors, a grammar for decoding if the model servers take one, and
  fine-tuning a local model.
