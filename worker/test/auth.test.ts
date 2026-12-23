import { describe, expect, it } from "vitest";
import { call, TOKEN } from "./helpers";

const ID = "a".repeat(40);
const KEY = "b".repeat(64);

const routes: [string, string, string?][] = [
  ["GET", `/mem/object/${ID}`],
  ["PUT", `/mem/object/${ID}`, "x"],
  ["POST", "/mem/objects", ""],
  ["POST", "/mem/objects/get", '{"ids":[]}'],
  ["GET", "/mem/ref?name=refs/heads/x"],
  ["GET", "/mem/refs?prefix=refs/"],
  ["POST", "/mem/cas", `{"name":"refs/x","expected":null,"new":"${ID}"}`],
  ["POST", "/chat/1/messages", '{"from":"a","text":"hi"}'],
  ["GET", "/chat/1/replies"],
  ["GET", "/chat/1/turn"],
  ["POST", "/chat/1/turns/t/close", '{"reply":null,"view":"","head":"x"}'],
  ["POST", "/jobs", '{"jobs":[]}'],
  ["POST", "/jobs/status", `{"keys":["${KEY}"]}`],
  ["GET", "/no/such/route"],
];

describe("bearer auth", () => {
  for (const [method, path, body] of routes) {
    it(`${method} ${path.split("?")[0]} rejects missing and wrong tokens`, async () => {
      const init: RequestInit = body === undefined ? { method } : { method, body };
      expect((await call(path, init, false)).status).toBe(401);
      expect((await call(path, { ...init, headers: { authorization: "Bearer nope" } })).status).toBe(401);
      expect((await call(path, { ...init, headers: { authorization: TOKEN } })).status).toBe(401);
      expect((await call(path, { ...init, headers: { authorization: `Basic ${TOKEN}` } })).status).toBe(401);
      expect((await call(path, { ...init, headers: { authorization: `Bearer ${TOKEN}x` } })).status).toBe(401);
    });
  }

  it("/health needs no token", async () => {
    const r = await call("/health", {}, false);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("unknown routes are 404 once authorized", async () => {
    expect((await call("/no/such/route")).status).toBe(404);
  });
});
