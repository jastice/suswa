import { env, exports } from "cloudflare:workers";
import { vi } from "vitest";
import type { Env } from "../src/env";

export const TOKEN = "test-token";
export const TG_SECRET = "tg-secret";
export const GROK_URL = "https://grok.test/hook";

export const appEnv = env as unknown as Env;

export const authHeaders = { authorization: `Bearer ${TOKEN}` };

export function call(path: string, init: RequestInit = {}, auth = true): Promise<Response> {
  const headers = new Headers(init.headers);
  if (auth && !headers.has("authorization")) headers.set("authorization", `Bearer ${TOKEN}`);
  return (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default.fetch(
    new Request(`https://worker.test${path}`, { ...init, headers }),
  );
}

export function postJson(path: string, body: unknown, auth = true): Promise<Response> {
  return call(path, { method: "POST", body: JSON.stringify(body) }, auth);
}

export async function sha1(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A git blob in loose-object form, "blob <n>\0<content>". */
export function blob(content: string): Uint8Array {
  const body = new TextEncoder().encode(content);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

export function frames(records: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const r of records) n += 4 + r.length;
  const out = new Uint8Array(n);
  const dv = new DataView(out.buffer);
  let off = 0;
  for (const r of records) {
    dv.setUint32(off, r.length);
    out.set(r, off + 4);
    off += 4 + r.length;
  }
  return out;
}

export function readFrames(b: Uint8Array): (Uint8Array | null)[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: (Uint8Array | null)[] = [];
  let off = 0;
  while (off < b.length) {
    const len = dv.getUint32(off);
    off += 4;
    if (len === 0xffffffff) {
      out.push(null);
    } else {
      out.push(b.slice(off, off + len));
      off += len;
    }
  }
  return out;
}

export async function putBlob(content: string): Promise<string> {
  const bytes = blob(content);
  const id = await sha1(bytes);
  const r = await call(`/mem/object/${id}`, { method: "PUT", body: bytes });
  if (r.status !== 200) throw new Error(`put failed: ${r.status}`);
  return id;
}

export interface FetchCall {
  url: string;
  init: RequestInit;
  json: any;
}

/**
 * Replaces global fetch (the Worker and its Durable Objects share the test
 * isolate): Grok webhook and Telegram are answered by the supplied handlers,
 * anything else throws, so no test can reach the network.
 */
export function mockFetch(opts: { grokStatus?: () => number; telegramStatus?: () => number; grokGate?: Promise<void>; telegramGate?: Promise<void> } = {}) {
  const calls: FetchCall[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const rawBody = init?.body;
    let parsed: any = undefined;
    try {
      parsed = typeof rawBody === "string" ? JSON.parse(rawBody) : undefined;
    } catch {
      /* not JSON */
    }
    calls.push({ url, init: init ?? {}, json: parsed });
    if (url === GROK_URL) {
      await opts.grokGate;
      if (opts.grokStatus?.() === -1) throw new Error("connection refused");
    }
    if (url === GROK_URL) return new Response("ok", { status: opts.grokStatus?.() ?? 200 });
    if (url.startsWith("https://api.telegram.org/")) {
      await opts.telegramGate;
      return new Response('{"ok":true}', { status: opts.telegramStatus?.() ?? 200 });
    }
    throw new Error(`unexpected outbound fetch: ${url}`);
  });
  return {
    calls,
    spy,
    grok: () => calls.filter((c) => c.url === GROK_URL),
    telegram: () => calls.filter((c) => c.url.startsWith("https://api.telegram.org/")),
  };
}
