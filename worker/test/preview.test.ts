import { describe, expect, it } from "vitest";
import { buildWebhookBody, MIN_PREVIEW } from "../src/preview";
import type { InMessage } from "../src/types";

const base = { turnId: "7b0c1f3e-0000-4000-8000-000000000000", chat: -1001234567890, head: "c".repeat(40), attempt: 2 };
const msg = (i: number, text: string, from = "Ada Lovelace"): InMessage => ({
  updateId: i,
  messageId: i,
  from,
  date: 1700000000,
  text,
});
const len = (b: unknown) => JSON.stringify(b).length;

describe("buildWebhookBody", () => {
  it("passes a small turn through untouched", () => {
    const ms = [msg(1, "hello"), msg(2, "world ✓")];
    const b = buildWebhookBody(base, ms, 3500);
    expect(b).toEqual({ ...base, truncated: false, messages: [
      { from: "Ada Lovelace", text: "hello" },
      { from: "Ada Lovelace", text: "world ✓" },
    ] });
    expect(Object.keys(b)).toEqual(["turnId", "chat", "head", "attempt", "truncated", "messages"]);
  });

  it("is exactly at the limit without truncating, and truncates one char above", () => {
    const ms = [msg(1, "x".repeat(300))];
    const n = len(buildWebhookBody(base, ms, 100000));
    expect(buildWebhookBody(base, ms, n).truncated).toBe(false);
    const b = buildWebhookBody(base, ms, n - 1);
    expect(b.truncated).toBe(true);
    expect(len(b)).toBeLessThanOrEqual(n - 1);
  });

  it("shortens a long single message, ending in an ellipsis, as little as needed", () => {
    const text = "abcdefghij".repeat(1000);
    const b = buildWebhookBody(base, [msg(1, text)], 3500);
    expect(b.truncated).toBe(true);
    const t = b.messages[0]!.text;
    expect(t.endsWith("…")).toBe(true);
    expect(text.startsWith(t.slice(0, -1))).toBe(true);
    expect(len(b)).toBeLessThanOrEqual(3500);
    // maximal: one more character would not fit
    const longer = { ...b, messages: [{ from: "Ada Lovelace", text: text.slice(0, t.length) + "…" }] };
    expect(len(longer)).toBeGreaterThan(3500);
  });

  it("shortens the newest message first and leaves older ones whole", () => {
    const old = "o".repeat(500);
    const b = buildWebhookBody(base, [msg(1, old), msg(2, "n".repeat(5000))], 3500);
    expect(b.truncated).toBe(true);
    expect(b.messages).toHaveLength(2);
    expect(b.messages[0]!.text).toBe(old);
    expect(b.messages[1]!.text.endsWith("…")).toBe(true);
    expect(b.messages[1]!.text.length).toBeGreaterThanOrEqual(MIN_PREVIEW);
  });

  it("drops the oldest messages when many are too big even at 200 characters", () => {
    const ms = Array.from({ length: 40 }, (_, i) => msg(i + 1, `m${i + 1} ` + "z".repeat(400)));
    const b = buildWebhookBody(base, ms, 3500);
    expect(b.truncated).toBe(true);
    expect(len(b)).toBeLessThanOrEqual(3500);
    expect(b.messages.length).toBeLessThan(40);
    expect(b.messages.length).toBeGreaterThan(5);
    // newest survive, in order, each at least 200 characters
    const kept = b.messages.map((m) => Number(m.text.split(" ")[0]!.slice(1)));
    expect(kept.at(-1)).toBe(40);
    expect(kept).toEqual(kept.map((_, i) => 40 - kept.length + 1 + i));
    for (const m of b.messages) expect(m.text.length).toBeGreaterThanOrEqual(MIN_PREVIEW);
  });

  it("keeps many short messages whole when they fit (truncated false)", () => {
    const ms = Array.from({ length: 30 }, (_, i) => msg(i + 1, `short ${i}`));
    const b = buildWebhookBody(base, ms, 3500);
    expect(b.truncated).toBe(false);
    expect(b.messages).toHaveLength(30);
  });

  it("cuts a single message below 200 characters only if it must", () => {
    const b = buildWebhookBody(base, [msg(1, "y".repeat(5000))], 300);
    expect(b.truncated).toBe(true);
    expect(len(b)).toBeLessThanOrEqual(300);
    expect(b.messages[0]!.text.length).toBeLessThan(MIN_PREVIEW);
    expect(b.messages[0]!.text.endsWith("…")).toBe(true);
  });

  it("does not split surrogate pairs", () => {
    const b = buildWebhookBody(base, [msg(1, "😀".repeat(3000))], 3500);
    expect(len(b)).toBeLessThanOrEqual(3500);
    const t = b.messages[0]!.text;
    expect(t.endsWith("…")).toBe(true);
    expect(/[\ud800-\udbff]…$/.test(t)).toBe(false);
    expect(JSON.parse(JSON.stringify(b))).toEqual(b);
  });

  it("always fits, over random message sets", () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const alphabet = ["a", "b", " ", "\n", '"', "\\", "é", "✓", "😀", "\u0001", "漢"];
    const text = (n: number) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join("");
    for (let round = 0; round < 300; round++) {
      const count = 1 + Math.floor(rnd() * 30);
      const ms = Array.from({ length: count }, (_, i) =>
        msg(i + 1, text(Math.floor(rnd() ** 3 * 3000)), text(1 + Math.floor(rnd() * 40)).trim() || "x"),
      );
      const limit = [600, 1000, 3500, 5000][Math.floor(rnd() * 4)]!;
      const b = buildWebhookBody({ ...base, attempt: 1 + Math.floor(rnd() * 3) }, ms, limit);
      const s = JSON.stringify(b);
      expect(s.length, `round ${round}`).toBeLessThanOrEqual(limit);
      expect(b.messages.length).toBeGreaterThanOrEqual(1);
      // the newest message is always present
      expect(b.messages.at(-1)!.from).toBe(ms.at(-1)!.from);
      const changed =
        b.messages.length !== ms.length || b.messages.some((m, i) => m.text !== ms[ms.length - b.messages.length + i]!.text);
      expect(b.truncated).toBe(changed);
      // a preview below 200 only for a lone message that could not fit otherwise
      if (b.messages.length > 1) {
        for (const [i, m] of b.messages.entries()) {
          const orig = ms[ms.length - b.messages.length + i]!.text;
          if (m.text !== orig) expect(m.text.length).toBeGreaterThanOrEqual(MIN_PREVIEW);
        }
      }
      // previews are prefixes of the originals
      for (const [i, m] of b.messages.entries()) {
        const orig = ms[ms.length - b.messages.length + i]!.text;
        if (m.text !== orig) expect(orig.startsWith(m.text.slice(0, -1))).toBe(true);
      }
    }
  });
});
