import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowMessage } from "../src/filter";
import { appEnv, call, isReplies, isTurnView, mockFetch, postJson, readAs } from "./helpers";

vi.mock("../src/filter", () => ({ allowMessage: vi.fn(async () => true) }));

let m: ReturnType<typeof mockFetch>;

beforeEach(() => {
  m = mockFetch();
  vi.mocked(allowMessage).mockClear();
});
afterEach(async () => {
  vi.mocked(allowMessage).mockImplementation(async () => true);
  vi.restoreAllMocks();
  await reset();
});

function send(chat: number, text: string, o: { from?: string; key?: string } = {}): Promise<Response> {
  return postJson(`/chat/${chat}/messages`, { from: o.from ?? "Ada Lovelace", text, key: o.key });
}

const replies = async (chat: number, after = 0) =>
  (await readAs(await call(`/chat/${chat}/replies?after=${after}`), isReplies)).replies;
const waitGrok = (n: number) => vi.waitFor(() => expect(m.grok()).toHaveLength(n));
const turn = (chat: number) => call(`/chat/${chat}/turn`);
const close = (chat: number, turnId: string, body: object) =>
  postJson(`/chat/${chat}/turns/${turnId}/close`, body);
const settle = () => new Promise((r) => setTimeout(r, 50));
const stubFor = (chat: number) => appEnv.CHATS.get(appEnv.CHATS.idFromName(`chat:${chat}`));
const HEAD = "c".repeat(40);

describe("message intake", () => {
  it("deduplicates messages by key", async () => {
    expect(await (await send(100, "hi", { key: "k1" })).json()).toEqual({ accepted: true });
    expect(await (await send(100, "hi", { key: "k1" })).json()).toEqual({ accepted: false });
    await waitGrok(1);
    await settle();
    expect(m.grok()).toHaveLength(1);
    const t = await readAs(await turn(100), isTurnView);
    expect(t.messages).toHaveLength(1);
  });

  it("answers 400 to bad bodies and 413 to oversized ones", async () => {
    const post = (body: string) => call("/chat/101/messages", { method: "POST", body });
    for (const body of ["{", "[]", '{"text":"x"}', '{"from":"a","text":""}', '{"from":"a","text":"x","key":5}']) {
      expect((await post(body)).status).toBe(400);
    }
    expect((await post(JSON.stringify({ from: "a", text: "x".repeat(1024 * 1024) }))).status).toBe(413);
    expect((await turn(101)).status).toBe(404);
    expect(vi.mocked(allowMessage)).not.toHaveBeenCalled();
  });

  it("drops a filter-blocked message", async () => {
    vi.mocked(allowMessage).mockResolvedValueOnce(false);
    expect(await (await send(102, "secret stuff")).json()).toEqual({ accepted: false });
    await settle();
    expect(m.grok()).toHaveLength(0);
    expect((await turn(102)).status).toBe(404);
    expect(vi.mocked(allowMessage)).toHaveBeenCalledTimes(1);
    // the next message is allowed and opens a turn containing only itself
    expect((await send(102, "fine")).status).toBe(200);
    await waitGrok(1);
    expect(m.grok()[0]!.json.messages.map((x) => x.text)).toEqual(["fine"]);
  });
});

describe("turns", () => {
  it("opens a turn on the first message and POSTs the exact webhook body", async () => {
    expect((await send(42, "hello")).status).toBe(200);
    await waitGrok(1);
    const [call0] = m.grok();
    expect(call0!.init.method).toBe("POST");
    const headers = new Headers(call0!.init.headers);
    expect(headers.get("authorization")).toBe("Bearer grok-key");
    expect(headers.get("content-type")).toBe("application/json");
    const body = call0!.json;
    expect(Object.keys(body)).toEqual(["turnId", "chat", "head", "attempt", "truncated", "messages"]);
    expect(Object.keys(body.messages[0]!)).toEqual(["from", "text"]);
    expect(body).toEqual({
      turnId: expect.any(String),
      chat: 42,
      head: null,
      attempt: 1,
      truncated: false,
      messages: [{ from: "Ada Lovelace", text: "hello" }],
    });
    const t = await turn(42);
    expect(t.status).toBe(200);
    // the full InMessage records stay available from GET /turn
    expect(await t.json()).toEqual({
      turnId: body.turnId,
      messages: [{ updateId: 1, from: "Ada Lovelace", date: expect.any(Number), text: "hello" }],
    });
  });

  it("holds a second message in the inbox while a turn is open", async () => {
    await send(44, "first");
    await waitGrok(1);
    expect((await send(44, "second")).status).toBe(200);
    await settle();
    expect(m.grok()).toHaveLength(1);
    const t = await readAs(await turn(44), isTurnView);
    expect(t.messages.map((x) => x.text)).toEqual(["first"]);
  });

  it("closes: keeps the reply to be read, stores the view, opens the next turn", async () => {
    await send(45, "first");
    await waitGrok(1);
    await send(45, "second");
    const { turnId } = m.grok()[0]!.json;

    const reply = "a".repeat(9000);
    const r = await close(45, turnId, { reply, view: "the view text", head: HEAD });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ closed: true, nextTurn: true });

    expect(await replies(45)).toEqual([{ seq: 1, turnId, date: expect.any(Number), text: reply }]);
    expect(await replies(45, 1)).toEqual([]);

    await waitGrok(2);
    const next = m.grok()[1]!.json;
    expect(next.turnId).not.toBe(turnId);
    expect(next).toEqual({
      turnId: expect.any(String),
      chat: 45,
      head: HEAD,
      attempt: 1,
      truncated: false,
      messages: [{ from: "Ada Lovelace", text: "second" }],
    });
    expect(JSON.stringify(next)).not.toContain("the view text");
    expect((await readAs(await turn(45), isTurnView)).turnId).toBe(next.turnId);
  });

  it("closes with no next turn when the inbox is empty, and with a null reply sends nothing", async () => {
    await send(46, "only");
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    const r = await close(46, turnId, { reply: null, view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect(await replies(46)).toEqual([]);
    expect((await turn(46)).status).toBe(404);
    // the head is remembered for the next turn
    await send(46, "again");
    await waitGrok(2);
    expect(m.grok()[1]!.json).not.toHaveProperty("memory");
    expect(m.grok()[1]!.json.head).toBe(HEAD);
  });

  it("closing twice, or an unknown turn, gives {closed:false}", async () => {
    await send(47, "x");
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    expect(await (await close(47, "no-such-turn", { reply: "r", view: "v", head: HEAD })).json()).toEqual({
      closed: false,
    });
    expect(await replies(47)).toEqual([]);
    expect(await (await close(47, turnId, { reply: "r", view: "v", head: HEAD })).json()).toEqual({
      closed: true,
      nextTurn: false,
    });
    const again = await close(47, turnId, { reply: "r", view: "v2", head: HEAD });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ closed: false });
    expect(await replies(47)).toHaveLength(1);
  });

  it("drops a retried message that was already closed", async () => {
    await send(48, "x", { key: "k" });
    await waitGrok(1);
    await close(48, m.grok()[0]!.json.turnId, { reply: null, view: "v", head: HEAD });
    expect((await send(48, "x", { key: "k" })).status).toBe(200);
    await settle();
    expect(m.grok()).toHaveLength(1);
    expect((await turn(48)).status).toBe(404);
  });

  it("validates the close body", async () => {
    await send(49, "x");
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    expect((await close(49, turnId, { reply: 5, view: "v", head: HEAD })).status).toBe(400);
    expect((await close(49, turnId, { reply: null, head: HEAD })).status).toBe(400);
    expect((await close(49, turnId, { reply: null, view: "v" })).status).toBe(400);
    expect((await call(`/chat/49/turns/${turnId}/close`, { method: "POST", body: "[" })).status).toBe(400);
    expect((await turn(49)).status).toBe(200);
  });

  it("works with negative chat ids", async () => {
    const chat = -1001234567890;
    await send(chat, "group hello");
    await waitGrok(1);
    expect(m.grok()[0]!.json.chat).toBe(chat);
    const t = await turn(chat);
    expect(t.status).toBe(200);
    const { turnId } = await readAs(t, isTurnView);
    const r = await close(chat, turnId, { reply: "hello group", view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect((await replies(chat)).map((x) => x.text)).toEqual(["hello group"]);
    // a different chat is unaffected
    expect((await turn(1001234567890)).status).toBe(404);
  });

  it("does not hold up the sender's 200 for the webhook POST", async () => {
    vi.restoreAllMocks();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    m = mockFetch({ grokGate: gate });
    const res = await send(50, "slow");
    expect(res.status).toBe(200);
    // the POST is still in flight (held by the gate) while the sender already has its 200
    await waitGrok(1);
    expect((await turn(50)).status).toBe(200);
    release();
    await settle();
  });

  it("keeps the turn when the webhook POST fails, and the alarm retries it", async () => {
    vi.restoreAllMocks();
    let status = 500;
    m = mockFetch({ grokStatus: () => status });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await send(51, "first");
    await waitGrok(1);
    await vi.waitFor(() => expect(errors.mock.calls.some((c) => String(c[0]).includes("webhook_failed"))).toBe(true));
    // the message is not stranded: the turn is still open
    const t1 = await readAs(await turn(51), isTurnView);
    expect(t1.turnId).toBe(m.grok()[0]!.json.turnId);

    status = 200;
    expect(await runDurableObjectAlarm(stubFor(51))).toBe(true);
    expect(m.grok()).toHaveLength(2);
    const body = m.grok()[1]!.json;
    expect(body.attempt).toBe(2);
    expect(body.turnId).not.toBe(t1.turnId);
    expect(body.messages).toEqual(m.grok()[0]!.json.messages);
    expect((await readAs(await turn(51), isTurnView)).turnId).toBe(body.turnId);
    // and it can be answered
    const r = await close(51, body.turnId, { reply: "answer", view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect(await replies(51)).toHaveLength(1);
  });

  it("gives up after MAX_ATTEMPTS failed webhook POSTs", async () => {
    vi.restoreAllMocks();
    m = mockFetch({ grokStatus: () => 500 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await send(52, "first");
    await waitGrok(1);
    await vi.waitFor(async () => expect((await turn(52)).status).toBe(200));
    // MAX_ATTEMPTS is 3: attempts 2 and 3 are retried by the alarm
    expect(await runDurableObjectAlarm(stubFor(52))).toBe(true);
    expect(await runDurableObjectAlarm(stubFor(52))).toBe(true);
    expect(m.grok().map((g) => g.json.attempt)).toEqual([1, 2, 3]);
    expect((await turn(52)).status).toBe(200);
    // the alarm after attempt 3 gives up and logs it
    expect(await runDurableObjectAlarm(stubFor(52))).toBe(true);
    expect(m.grok()).toHaveLength(3);
    expect((await turn(52)).status).toBe(404);
    expect(errors.mock.calls.some((c) => String(c[0]).includes("turn_gave_up"))).toBe(true);
    expect(await runDurableObjectAlarm(stubFor(52))).toBe(false);

    // the next message starts afresh with the old one still in the inbox
    vi.restoreAllMocks();
    m = mockFetch();
    await send(52, "second");
    await waitGrok(1);
    expect(m.grok()[0]!.json.attempt).toBe(1);
    expect(m.grok()[0]!.json.messages.map((x) => x.text)).toEqual(["first", "second"]);
  });

  it("treats a thrown webhook POST like a failed one", async () => {
    vi.restoreAllMocks();
    m = mockFetch({ grokStatus: () => -1 });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await send(54, "first");
    await waitGrok(1);
    await settle();
    expect((await turn(54)).status).toBe(200);
  });
});

describe("webhook preview", () => {
  it("shortens a long message in the webhook but keeps it whole in GET /turn", async () => {
    const long = "word ".repeat(4000);
    await send(70, long);
    await waitGrok(1);
    const raw = m.grok()[0]!.init.body;
    if (typeof raw !== "string") throw new Error("the webhook body is not text");
    expect(raw.length).toBeLessThanOrEqual(3500);
    const body = m.grok()[0]!.json;
    expect(body.truncated).toBe(true);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]!.text.endsWith("…")).toBe(true);
    expect(long.startsWith(body.messages[0]!.text.slice(0, -1))).toBe(true);
    const t = await readAs(await turn(70), isTurnView);
    expect(t.messages[0]!.text).toBe(long);
  });
});

describe("timeouts", () => {
  it("retries with the same messages and a new turn id, then gives up after MAX_ATTEMPTS (3)", async () => {
    await send(60, "stuck");
    await waitGrok(1);
    const first = m.grok()[0]!.json;
    expect(first.attempt).toBe(1);

    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(2);
    const second = m.grok()[1]!.json;
    expect(second.attempt).toBe(2);
    expect(second.turnId).not.toBe(first.turnId);
    expect(second.messages).toEqual(first.messages);
    expect((await readAs(await turn(60), isTurnView)).turnId).toBe(second.turnId);

    // the dead turn id can no longer be closed
    expect(await (await close(60, first.turnId, { reply: "late", view: "v", head: HEAD })).json()).toEqual({
      closed: false,
    });
    expect(await replies(60)).toEqual([]);

    // attempt 3 (== MAX_ATTEMPTS) is the last
    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(3);
    expect(m.grok()[2]!.json.attempt).toBe(3);
    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(3);
    expect((await turn(60)).status).toBe(404);

    // the next message opens a fresh turn carrying the old message too
    await send(60, "ping");
    await waitGrok(4);
    const third = m.grok()[3]!.json;
    expect(third.attempt).toBe(1);
    expect(third.messages.map((x) => x.text)).toEqual(["stuck", "ping"]);
  });

  it("has no alarm left after a turn closes", async () => {
    await send(61, "x");
    await waitGrok(1);
    await close(61, m.grok()[0]!.json.turnId, { reply: null, view: "v", head: HEAD });
    expect(await runDurableObjectAlarm(stubFor(61))).toBe(false);
    expect(m.grok()).toHaveLength(1);
  });
});
