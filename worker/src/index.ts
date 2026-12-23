import { ChatRoom } from "./chatroom";
import type { CloseBody } from "./chatroom";
import type { Env } from "./env";
import { allowMessage } from "./filter";
import { handleJobs, handleQueue } from "./jobs";
import { handleMem } from "./mem";
import { RefStore } from "./refstore";
import type { InMessage, JobMessage, TelegramUpdate } from "./types";
import { bad, HttpError, isObject, json, readJson, safeEqual } from "./util";

export { ChatRoom, RefStore };

async function authorized(req: Request, env: Env): Promise<boolean> {
  const secret = env.SUSWA_TOKEN;
  if (!secret) return false;
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return false;
  return safeEqual(h.slice("Bearer ".length), secret);
}

function displayName(u: NonNullable<TelegramUpdate["message"]>["from"]): string | null {
  if (!u) return null;
  const name = [u.first_name, u.last_name].filter((s): s is string => !!s).join(" ").trim();
  if (name) return name;
  if (u.username) return `@${u.username}`;
  return String(u.id);
}

function toInMessage(update: TelegramUpdate): { chatId: string; msg: InMessage } | null {
  const m = update.message;
  if (!m || typeof m.text !== "string" || !isObject(m.chat)) return null;
  if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) return null;
  if (!Number.isSafeInteger(m.chat.id) || !Number.isSafeInteger(m.message_id)) return null;
  return {
    chatId: String(m.chat.id),
    msg: {
      updateId: update.update_id,
      messageId: m.message_id,
      from: displayName(m.from) ?? String(m.chat.id),
      date: Number.isFinite(m.date) ? m.date : 0,
      text: m.text,
    },
  };
}

function chatStub(env: Env, chatId: string): DurableObjectStub<ChatRoom> {
  return env.CHATS.get(env.CHATS.idFromName(`chat:${chatId}`));
}

function logAsync(what: string, p: Promise<unknown>): Promise<void> {
  return p.then(
    () => undefined,
    (e) => console.error(JSON.stringify({ event: "async_failed", what, error: String(e) })),
  );
}

async function handleTelegram(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const given = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!env.TELEGRAM_WEBHOOK_SECRET || !(await safeEqual(given, env.TELEGRAM_WEBHOOK_SECRET))) {
    return json(401, { error: "unauthorized" });
  }
  const update = (await readJson(req)) as TelegramUpdate;
  if (!isObject(update)) throw bad("expected an update object");
  const parsed = toInMessage(update);
  if (parsed === null) return json(200, { ok: true, dropped: "not a text message" });
  if (!(await allowMessage(env, update))) return json(200, { ok: true, dropped: "filtered" });
  const stub = chatStub(env, parsed.chatId);
  const r = await stub.ingest(parsed.chatId, parsed.msg);
  // The webhook POST must not delay Telegram's 200.
  if (r.deliver !== null) ctx.waitUntil(logAsync("deliver", stub.deliver(r.deliver)));
  return json(200, { ok: true });
}

async function handleChat(req: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  let m = /^\/chat\/(-?\d+)\/turn$/.exec(url.pathname);
  if (m) {
    if (req.method !== "GET") return json(405, { error: "method not allowed" });
    const t = await chatStub(env, m[1] as string).getTurn();
    return t === null ? json(404, { error: "no open turn" }) : json(200, t);
  }
  m = /^\/chat\/(-?\d+)\/turns\/([^/]+)\/close$/.exec(url.pathname);
  if (m) {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body)) throw bad("expected an object");
    const reply = body.reply ?? null;
    if (reply !== null && typeof reply !== "string") throw bad("reply must be a string or null");
    if (typeof body.view !== "string") throw bad("view must be a string");
    if (typeof body.head !== "string") throw bad("head must be a string");
    const close: CloseBody = { reply, view: body.view, head: body.head };
    const stub = chatStub(env, m[1] as string);
    const r = await stub.close(decodeURIComponent(m[2] as string), close);
    if (r.error) return json(502, { closed: false, error: r.error });
    if (r.deliver) ctx.waitUntil(logAsync("deliver", stub.deliver(r.deliver)));
    return json(200, r.closed ? { closed: true, nextTurn: r.nextTurn === true } : { closed: false });
  }
  return null;
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/health") return json(200, { ok: true });
  if (url.pathname === "/telegram") {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    return handleTelegram(req, env, ctx);
  }
  if (!(await authorized(req, env))) return json(401, { error: "unauthorized" });
  const res =
    (await handleMem(req, env, url)) ??
    (await handleChat(req, env, url, ctx)) ??
    (await handleJobs(req, env, url));
  return res ?? json(404, { error: "not found" });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, e.body);
      console.error(JSON.stringify({ event: "unhandled", error: String(e) }));
      return json(500, { error: "internal error" });
    }
  },

  async queue(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
    await handleQueue(batch, env);
  },
} satisfies ExportedHandler<Env, JobMessage>;
