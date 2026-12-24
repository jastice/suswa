---
okf_version: "0.2"
title: suswa Documents
description: How suswa works.
---

# suswa Documents

## The local service

This is how suswa runs.

- [Local service](/CONTRACT-4L.md) - The chat service on one machine: configuration, storage, models and its web page.
- [Program benchmark](/PROGRAMS-BENCHMARK.md) - How well models write Unison programs for the run tool.

## The hosted harness

An earlier shape with a Cloudflare Worker and the Anthropic API.
The code is still here and tested.

- [Harness on a host](/CONTRACT-4A.md) - The webhook harness: model handler, turn loop, server and wiring.
- [Worker and relay protocol](/CONTRACT-4G.md) - The HTTP contract between the Cloudflare Worker and the program that runs turns.
