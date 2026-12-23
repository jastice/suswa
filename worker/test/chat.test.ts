import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowMessage } from "../src/filter";
import { appEnv, call, mockFetch, postJson, TG_SECRET } from "./helpers";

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

interface Opts {
  messageId?: number;
  from?: object | null;
  date?: number;
}

function textUpdate(updateId: number, chatId: number, text: string, o: Opts = {}) {
  const from =
    o.from === null ? undefined : (o.from ?? { id: 99, first_name: "Ada", last_name: "Lovelace", username: "ada" });
  return {
    update_id: updateId,
    message: {
      message_id: o.messageId ?? updateId * 10,
      from,
      chat: { id: chatId, type: "private" },
      date: o.date ?? 1700000000 + updateId,
      text,
    },
  };
}

function tg(update: unknown): Promise<Response> {
  return call(
    "/telegram",
    { method: "POST", body: JSON.stringify(update), headers: { "x-telegram-bot-api-secret-token": TG_SECRET } },
    false,
  );
}

const waitGrok = (n: number) => vi.waitFor(() => expect(m.grok()).toHaveLength(n));
const turn = (chat: number) => call(`/chat/${chat}/turn`);
const close = (chat: number, turnId: string, body: object) =>
  postJson(`/chat/${chat}/turns/${turnId}/close`, body);
const settle = () => new Promise((r) => setTimeout(r, 50));
const stubFor = (chat: number) => appEnv.CHATS.get(appEnv.CHATS.idFromName(`chat:${chat}`));
const HEAD = "c".repeat(40);

describe("telegram intake", () => {
  it("deduplicates updates by update_id", async () => {
    const u = textUpdate(1, 100, "hi");
    expect((await tg(u)).status).toBe(200);
    expect((await tg(u)).status).toBe(200);
    expect((await tg(u)).status).toBe(200);
    await waitGrok(1);
    await settle();
    expect(m.grok()).toHaveLength(1);
    const t = (await (await turn(100)).json()) as { messages: unknown[] };
    expect(t.messages).toHaveLength(1);
  });

  it("drops non-text and non-message updates with 200", async () => {
    const photo = { update_id: 5, message: { message_id: 1, chat: { id: 101 }, date: 1, from: { id: 1 }, photo: [{}] } };
    const edited = { update_id: 6, edited_message: textUpdate(6, 101, "edit").message };
    const cb = { update_id: 7, callback_query: { id: "x" } };
    const channel = { update_id: 8, channel_post: textUpdate(8, 101, "post").message };
    for (const u of [photo, edited, cb, channel, { update_id: 9 }]) {
      expect((await tg(u)).status).toBe(200);
    }
    await settle();
    expect(m.grok()).toHaveLength(0);
    expect((await turn(101)).status).toBe(404);
    expect(vi.mocked(allowMessage)).not.toHaveBeenCalled();
  });

  it("answers 400 to garbage and 413 to oversized bodies", async () => {
    const h = { "x-telegram-bot-api-secret-token": TG_SECRET };
    expect((await call("/telegram", { method: "POST", body: "{", headers: h }, false)).status).toBe(400);
    const big = JSON.stringify({ update_id: 1, pad: "x".repeat(1024 * 1024) });
    expect((await call("/telegram", { method: "POST", body: big, headers: h }, false)).status).toBe(413);
  });

  it("drops a filter-blocked message", async () => {
    vi.mocked(allowMessage).mockResolvedValueOnce(false);
    expect((await tg(textUpdate(1, 102, "secret stuff"))).status).toBe(200);
    await settle();
    expect(m.grok()).toHaveLength(0);
    expect((await turn(102)).status).toBe(404);
    expect(vi.mocked(allowMessage)).toHaveBeenCalledTimes(1);
    // the next message is allowed and opens a turn containing only itself
    expect((await tg(textUpdate(2, 102, "fine"))).status).toBe(200);
    await waitGrok(1);
    expect(m.grok()[0]!.json.messages.map((x: { text: string }) => x.text)).toEqual(["fine"]);
  });
});

describe("turns", () => {
  it("opens a turn on the first message and POSTs the exact webhook body", async () => {
    expect((await tg(textUpdate(1, 42, "hello", { messageId: 10, date: 1700000000 }))).status).toBe(200);
    await waitGrok(1);
    const [call0] = m.grok();
    expect(call0!.init.method).toBe("POST");
    const headers = new Headers(call0!.init.headers);
    expect(headers.get("authorization")).toBe("Bearer grok-key");
    expect(headers.get("content-type")).toBe("application/json");
    const body = call0!.json;
    expect(Object.keys(body)).toEqual(["turnId", "chat", "head", "attempt", "truncated", "messages"]);
    expect(Object.keys(body.messages[0])).toEqual(["from", "text"]);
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
      messages: [{ updateId: 1, messageId: 10, from: "Ada Lovelace", date: 1700000000, text: "hello" }],
    });
  });

  it("names the sender by name, then @username, then id", async () => {
    await tg(textUpdate(1, 43, "a", { from: { id: 7, first_name: "Grace" } }));
    await waitGrok(1);
    await tg(textUpdate(2, 43, "b", { from: { id: 8, username: "bob" } }));
    await tg(textUpdate(3, 43, "c", { from: { id: 9 } }));
    const { turnId } = (await (await turn(43)).json()) as { turnId: string };
    await close(43, turnId, { reply: null, view: "v", head: HEAD });
    await waitGrok(2);
    expect(m.grok()[1]!.json.messages.map((x: { from: string }) => x.from)).toEqual(["@bob", "9"]);
    expect(m.grok()[0]!.json.messages[0].from).toBe("Grace");
  });

  it("holds a second message in the inbox while a turn is open", async () => {
    await tg(textUpdate(1, 44, "first"));
    await waitGrok(1);
    expect((await tg(textUpdate(2, 44, "second"))).status).toBe(200);
    await settle();
    expect(m.grok()).toHaveLength(1);
    const t = (await (await turn(44)).json()) as { messages: { text: string }[] };
    expect(t.messages.map((x) => x.text)).toEqual(["first"]);
  });

  it("closes: sends the reply split at 4096, stores the view, opens the next turn", async () => {
    await tg(textUpdate(1, 45, "first"));
    await waitGrok(1);
    await tg(textUpdate(2, 45, "second"));
    const { turnId } = m.grok()[0]!.json;

    const reply = "a".repeat(4096) + "b".repeat(4096) + "c".repeat(10);
    const r = await close(45, turnId, { reply, view: "the view text", head: HEAD });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ closed: true, nextTurn: true });

    const sent = m.telegram();
    expect(sent).toHaveLength(3);
    expect(sent[0]!.url).toBe("https://api.telegram.org/bot123:bot-token/sendMessage");
    expect(sent.map((s) => s.json.text.length)).toEqual([4096, 4096, 10]);
    expect(sent.map((s) => s.json.text).join("")).toBe(reply);
    expect(sent.every((s) => s.json.chat_id === 45)).toBe(true);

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
    expect(((await (await turn(45)).json()) as { turnId: string }).turnId).toBe(next.turnId);
  });

  it("closes with no next turn when the inbox is empty, and with a null reply sends nothing", async () => {
    await tg(textUpdate(1, 46, "only"));
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    const r = await close(46, turnId, { reply: null, view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect(m.telegram()).toHaveLength(0);
    expect((await turn(46)).status).toBe(404);
    // the head is remembered for the next turn
    await tg(textUpdate(2, 46, "again"));
    await waitGrok(2);
    expect(m.grok()[1]!.json.memory).toBeUndefined();
    expect(m.grok()[1]!.json.head).toBe(HEAD);
  });

  it("closing twice, or an unknown turn, gives {closed:false}", async () => {
    await tg(textUpdate(1, 47, "x"));
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    expect(await (await close(47, "no-such-turn", { reply: "r", view: "v", head: HEAD })).json()).toEqual({
      closed: false,
    });
    expect(m.telegram()).toHaveLength(0);
    expect(await (await close(47, turnId, { reply: "r", view: "v", head: HEAD })).json()).toEqual({
      closed: true,
      nextTurn: false,
    });
    const again = await close(47, turnId, { reply: "r", view: "v2", head: HEAD });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ closed: false });
    expect(m.telegram()).toHaveLength(1);
  });

  it("drops a retried update that was already closed", async () => {
    const u = textUpdate(1, 48, "x");
    await tg(u);
    await waitGrok(1);
    await close(48, m.grok()[0]!.json.turnId, { reply: null, view: "v", head: HEAD });
    expect((await tg(u)).status).toBe(200);
    await settle();
    expect(m.grok()).toHaveLength(1);
    expect((await turn(48)).status).toBe(404);
  });

  it("validates the close body", async () => {
    await tg(textUpdate(1, 49, "x"));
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
    await tg(textUpdate(1, chat, "group hello"));
    await waitGrok(1);
    expect(m.grok()[0]!.json.chat).toBe(chat);
    const t = await turn(chat);
    expect(t.status).toBe(200);
    const { turnId } = (await t.json()) as { turnId: string };
    const r = await close(chat, turnId, { reply: "hello group", view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect(m.telegram()[0]!.json).toEqual({ chat_id: chat, text: "hello group" });
    // a different chat is unaffected
    expect((await turn(1001234567890)).status).toBe(404);
  });

  it("does not hold up Telegram's 200 for the webhook POST", async () => {
    vi.restoreAllMocks();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    m = mockFetch({ grokGate: gate });
    const res = await tg(textUpdate(1, 50, "slow"));
    expect(res.status).toBe(200);
    // the POST is still in flight (held by the gate) while Telegram already has its 200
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
    await tg(textUpdate(1, 51, "first"));
    await waitGrok(1);
    await vi.waitFor(() => expect(errors.mock.calls.some((c) => String(c[0]).includes("webhook_failed"))).toBe(true));
    // the message is not stranded: the turn is still open
    const t1 = (await (await turn(51)).json()) as { turnId: string; messages: unknown[] };
    expect(t1.turnId).toBe(m.grok()[0]!.json.turnId);

    status = 200;
    expect(await runDurableObjectAlarm(stubFor(51))).toBe(true);
    expect(m.grok()).toHaveLength(2);
    const body = m.grok()[1]!.json;
    expect(body.attempt).toBe(2);
    expect(body.turnId).not.toBe(t1.turnId);
    expect(body.messages).toEqual(m.grok()[0]!.json.messages);
    expect(((await (await turn(51)).json()) as { turnId: string }).turnId).toBe(body.turnId);
    // and it can be answered
    const r = await close(51, body.turnId, { reply: "answer", view: "v", head: HEAD });
    expect(await r.json()).toEqual({ closed: true, nextTurn: false });
    expect(m.telegram()).toHaveLength(1);
  });

  it("gives up after MAX_ATTEMPTS failed webhook POSTs", async () => {
    vi.restoreAllMocks();
    m = mockFetch({ grokStatus: () => 500 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await tg(textUpdate(1, 52, "first"));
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
    await tg(textUpdate(2, 52, "second"));
    await waitGrok(1);
    expect(m.grok()[0]!.json.attempt).toBe(1);
    expect(m.grok()[0]!.json.messages.map((x: { text: string }) => x.text)).toEqual(["first", "second"]);
  });

  it("treats a thrown webhook POST like a failed one", async () => {
    vi.restoreAllMocks();
    m = mockFetch({ grokStatus: () => -1 });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await tg(textUpdate(1, 54, "first"));
    await waitGrok(1);
    await settle();
    expect((await turn(54)).status).toBe(200);
  });

  it("postpones the alarm while a close is still sending to Telegram", async () => {
    vi.restoreAllMocks();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    m = mockFetch({ telegramGate: gate });
    await tg(textUpdate(1, 55, "x"));
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;

    const closing = close(55, turnId, { reply: "the answer", view: "v", head: HEAD });
    await vi.waitFor(() => expect(m.telegram()).toHaveLength(1));
    // the alarm fires mid-send: it must neither clear the turn nor start attempt 2
    expect(await runDurableObjectAlarm(stubFor(55))).toBe(true);
    expect(m.grok()).toHaveLength(1);
    expect(((await (await turn(55)).json()) as { turnId: string }).turnId).toBe(turnId);

    release();
    expect(await (await closing).json()).toEqual({ closed: true, nextTurn: false });
    expect(m.telegram()).toHaveLength(1);
    expect(m.grok()).toHaveLength(1);
    expect((await turn(55)).status).toBe(404);
    expect(await runDurableObjectAlarm(stubFor(55))).toBe(false);
  });

  it("keeps the turn open and resumes without resending when Telegram refuses a part", async () => {
    vi.restoreAllMocks();
    let n = 0;
    m = mockFetch({ telegramStatus: () => (++n === 2 ? 500 : 200) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await tg(textUpdate(1, 53, "x"));
    await waitGrok(1);
    const { turnId } = m.grok()[0]!.json;
    const reply = "a".repeat(4096) + "b".repeat(5);
    const first = await close(53, turnId, { reply, view: "v", head: HEAD });
    expect(first.status).toBe(502);
    expect((await turn(53)).status).toBe(200);
    const second = await close(53, turnId, { reply, view: "v", head: HEAD });
    expect(await second.json()).toEqual({ closed: true, nextTurn: false });
    expect(m.telegram().map((s) => s.json.text.length)).toEqual([4096, 5, 5]);
  });
});

describe("webhook preview", () => {
  it("shortens a long message in the webhook but keeps it whole in GET /turn", async () => {
    const long = "word ".repeat(4000);
    await tg(textUpdate(1, 70, long));
    await waitGrok(1);
    const raw = m.grok()[0]!.init.body as string;
    expect(raw.length).toBeLessThanOrEqual(3500);
    const body = m.grok()[0]!.json;
    expect(body.truncated).toBe(true);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].text.endsWith("…")).toBe(true);
    expect(long.startsWith(body.messages[0].text.slice(0, -1))).toBe(true);
    const t = (await (await turn(70)).json()) as { messages: { text: string }[] };
    expect(t.messages[0]!.text).toBe(long);
  });
});

describe("timeouts", () => {
  it("retries with the same messages and a new turn id, then gives up after MAX_ATTEMPTS (3)", async () => {
    await tg(textUpdate(1, 60, "stuck"));
    await waitGrok(1);
    const first = m.grok()[0]!.json;
    expect(first.attempt).toBe(1);

    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(2);
    const second = m.grok()[1]!.json;
    expect(second.attempt).toBe(2);
    expect(second.turnId).not.toBe(first.turnId);
    expect(second.messages).toEqual(first.messages);
    expect(((await (await turn(60)).json()) as { turnId: string }).turnId).toBe(second.turnId);

    // the dead turn id can no longer be closed
    expect(await (await close(60, first.turnId, { reply: "late", view: "v", head: HEAD })).json()).toEqual({
      closed: false,
    });
    expect(m.telegram()).toHaveLength(0);

    // attempt 3 (== MAX_ATTEMPTS) is the last
    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(3);
    expect(m.grok()[2]!.json.attempt).toBe(3);
    expect(await runDurableObjectAlarm(stubFor(60))).toBe(true);
    expect(m.grok()).toHaveLength(3);
    expect((await turn(60)).status).toBe(404);

    // the next Telegram message opens a fresh turn carrying the old message too
    await tg(textUpdate(2, 60, "ping"));
    await waitGrok(4);
    const third = m.grok()[3]!.json;
    expect(third.attempt).toBe(1);
    expect(third.messages.map((x: { text: string }) => x.text)).toEqual(["stuck", "ping"]);
  });

  it("has no alarm left after a turn closes", async () => {
    await tg(textUpdate(1, 61, "x"));
    await waitGrok(1);
    await close(61, m.grok()[0]!.json.turnId, { reply: null, view: "v", head: HEAD });
    expect(await runDurableObjectAlarm(stubFor(61))).toBe(false);
    expect(m.grok()).toHaveLength(1);
  });
});
