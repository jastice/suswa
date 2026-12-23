import { ChatRoom } from "./chatroom";
import { isString } from "./check";
import type { CloseBody } from "./chatroom";
import type { Env } from "./env";
import { allowMessage } from "./filter";
import { handleJobs, handleQueue } from "./jobs";
import { handleMem } from "./mem";
import { RefStore } from "./refstore";
import type { JobMessage, NewMessage } from "./types";
import { bad, HttpError, isObject, json, readJson, safeEqual } from "./util";

export { ChatRoom, RefStore };

async function authorized(req: Request, env: Env): Promise<boolean> {
  const secret = env.SUSWA_TOKEN;
  if (!secret) return false;
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return false;
  return safeEqual(h.slice("Bearer ".length), secret);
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

const MAX_KEY = 200;

function newMessage(body: unknown): NewMessage {
  if (!isObject(body)) throw bad("expected an object");
  const { from, text, key } = body;
  if (!isString(from) || from === "") throw bad("from must be a non-empty string");
  if (!isString(text) || text === "") throw bad("text must be a non-empty string");
  if (key === undefined) return { from, text };
  if (!isString(key) || key === "" || key.length > MAX_KEY) {
    throw bad(`key must be a string of 1 to ${MAX_KEY} characters`);
  }
  return { from, text, key };
}

async function handleChat(req: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response | null> {
  const posted = /^\/chat\/(-?\d+)\/messages$/.exec(url.pathname)?.[1];
  if (posted !== undefined) {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const msg = newMessage(await readJson(req));
    if (!(await allowMessage(env, msg))) return json(200, { accepted: false });
    const stub = chatStub(env, posted);
    const r = await stub.ingest(posted, msg);
    // The response must not wait for the turn webhook.
    if (r.deliver !== null) ctx.waitUntil(logAsync("deliver", stub.deliver(r.deliver)));
    return json(200, { accepted: r.accepted });
  }
  const replied = /^\/chat\/(-?\d+)\/replies$/.exec(url.pathname)?.[1];
  if (replied !== undefined) {
    if (req.method !== "GET") return json(405, { error: "method not allowed" });
    const after = Number(url.searchParams.get("after") ?? "0");
    if (!Number.isSafeInteger(after) || after < 0) throw bad("after must be a non-negative integer");
    return json(200, { replies: await chatStub(env, replied).getReplies(after) });
  }
  const polled = /^\/chat\/(-?\d+)\/turn$/.exec(url.pathname)?.[1];
  if (polled !== undefined) {
    if (req.method !== "GET") return json(405, { error: "method not allowed" });
    const t = await chatStub(env, polled).getTurn();
    return t === null ? json(404, { error: "no open turn" }) : json(200, t);
  }
  const [, chatId, turnId] = /^\/chat\/(-?\d+)\/turns\/([^/]+)\/close$/.exec(url.pathname) ?? [];
  if (chatId !== undefined && turnId !== undefined) {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body)) throw bad("expected an object");
    const reply = body.reply ?? null;
    if (reply !== null && typeof reply !== "string") throw bad("reply must be a string or null");
    if (typeof body.view !== "string") throw bad("view must be a string");
    if (typeof body.head !== "string") throw bad("head must be a string");
    const close: CloseBody = { reply, view: body.view, head: body.head };
    const stub = chatStub(env, chatId);
    const r = await stub.close(decodeURIComponent(turnId), close);
    if (r.deliver) ctx.waitUntil(logAsync("deliver", stub.deliver(r.deliver)));
    return json(200, r.closed ? { closed: true, nextTurn: r.nextTurn === true } : { closed: false });
  }
  return null;
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/health") return json(200, { ok: true });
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
