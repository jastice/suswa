import { reset } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { isString, shape } from "../src/check";
import { blob, call, frames, postJson, putBlob, readAs, readFrames, sha1 } from "./helpers";

afterEach(() => reset());

describe("objects", () => {
  it("round-trips a single object", async () => {
    const bytes = blob("hello");
    const id = await sha1(bytes);
    const put = await call(`/mem/object/${id}`, { method: "PUT", body: bytes });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ id });
    // idempotent
    expect((await call(`/mem/object/${id}`, { method: "PUT", body: bytes })).status).toBe(200);
    const got = await call(`/mem/object/${id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
  });

  it("404s on an absent object", async () => {
    expect((await call(`/mem/object/${"0".repeat(40)}`)).status).toBe(404);
  });

  it("rejects a SHA-1 mismatch with 400 and stores nothing", async () => {
    const id = await sha1(blob("one"));
    const r = await call(`/mem/object/${id}`, { method: "PUT", body: blob("two") });
    expect(r.status).toBe(400);
    expect((await call(`/mem/object/${id}`)).status).toBe(404);
  });

  it("rejects a malformed id", async () => {
    expect((await call("/mem/object/xyz", { method: "PUT", body: "x" })).status).toBe(400);
    expect((await call(`/mem/object/${"A".repeat(40)}`)).status).toBe(400);
  });

  it("round-trips a framed batch, with a missing record as 0xFFFFFFFF", async () => {
    const [first, second, third] = [blob("a"), blob("bb"), blob("ccc")] as const;
    const objs = [first, second, third];
    const ids = await Promise.all(objs.map(sha1));
    const put = await call("/mem/objects", { method: "POST", body: frames(objs) });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ ids });

    const missing = "1".repeat(40);
    const get = await postJson("/mem/objects/get", { ids: [ids[2], missing, ids[0]] });
    expect(get.status).toBe(200);
    const raw = new Uint8Array(await get.arrayBuffer());
    // wire check of the missing record: 4 bytes of 0xFF, nothing after it
    const recs = readFrames(raw);
    expect(recs).toHaveLength(3);
    expect(recs[0]).toEqual(third);
    expect(recs[1]).toBeNull();
    expect(recs[2]).toEqual(first);
    const firstLen = 4 + third.length;
    expect([...raw.slice(firstLen, firstLen + 4)]).toEqual([255, 255, 255, 255]);
    expect(raw.length).toBe(firstLen + 4 + 4 + first.length);
  });

  it("accepts an empty batch", async () => {
    const r = await call("/mem/objects", { method: "POST", body: new Uint8Array(0) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ids: [] });
  });

  it("stores nothing when a frame is malformed", async () => {
    const good = blob("good");
    const id = await sha1(good);
    const ok = frames([good]);
    for (const tail of [[0, 0, 0], [0, 0, 0, 9, 1, 2], [255, 255, 255, 255]]) {
      const body = new Uint8Array(ok.length + tail.length);
      body.set(ok);
      body.set(tail, ok.length);
      expect((await call("/mem/objects", { method: "POST", body })).status).toBe(400);
      expect((await call(`/mem/object/${id}`)).status).toBe(404);
    }
  });

  it("rejects more than 256 ids in a batch get, accepts 256", async () => {
    const ids = Array.from({ length: 257 }, (_, i) => i.toString(16).padStart(40, "0"));
    expect((await postJson("/mem/objects/get", { ids })).status).toBe(400);
    const r = await postJson("/mem/objects/get", { ids: ids.slice(0, 256) });
    expect(r.status).toBe(200);
    expect(readFrames(new Uint8Array(await r.arrayBuffer()))).toHaveLength(256);
  });

  it("rejects bad batch-get bodies", async () => {
    expect((await postJson("/mem/objects/get", { ids: ["nope"] })).status).toBe(400);
    expect((await postJson("/mem/objects/get", { ids: [1] })).status).toBe(400);
    expect((await postJson("/mem/objects/get", {})).status).toBe(400);
    expect((await call("/mem/objects/get", { method: "POST", body: "{" })).status).toBe(400);
  });

  it("caps bodies at 1 MB with 413", async () => {
    const big = new Uint8Array(1024 * 1024 + 1);
    expect((await call("/mem/objects", { method: "POST", body: big })).status).toBe(413);
    const id = await sha1(big);
    expect((await call(`/mem/object/${id}`, { method: "PUT", body: big })).status).toBe(413);
    expect((await call("/mem/objects/get", { method: "POST", body: big })).status).toBe(413);
    // exactly 1 MB is fine
    const edge = new Uint8Array(1024 * 1024);
    expect((await call("/mem/objects", { method: "POST", body: frames([edge.subarray(4)]) })).status).toBe(200);
  });
});

describe("refs", () => {
  const cas = (name: string, expected: string | null, next: string) =>
    postJson("/mem/cas", { name, expected, new: next });

  it("creates, updates and reads a ref", async () => {
    const a = await putBlob("a");
    const b = await putBlob("b");
    expect((await call("/mem/ref?name=refs/heads/main")).status).toBe(404);

    const created = await cas("refs/heads/main", null, a);
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ ok: true });
    const got = await call("/mem/ref?name=" + encodeURIComponent("refs/heads/main"));
    expect(await got.json()).toEqual({ id: a });

    const updated = await cas("refs/heads/main", a, b);
    expect(updated.status).toBe(200);
    expect(await (await call("/mem/ref?name=refs/heads/main")).json()).toEqual({ id: b });
  });

  it("409s with the current value on a mismatch", async () => {
    const a = await putBlob("a");
    const b = await putBlob("b");
    await cas("refs/x", null, a);

    const wrongExpected = await cas("refs/x", b, b);
    expect(wrongExpected.status).toBe(409);
    expect(await wrongExpected.json()).toEqual({ ok: false, current: a });

    const createOnExisting = await cas("refs/x", null, b);
    expect(createOnExisting.status).toBe(409);
    expect(await createOnExisting.json()).toEqual({ ok: false, current: a });

    const updateAbsent = await cas("refs/absent", a, b);
    expect(updateAbsent.status).toBe(409);
    expect(await updateAbsent.json()).toEqual({ ok: false, current: null });
    expect((await call("/mem/ref?name=refs/absent")).status).toBe(404);
  });

  it("422s when the new object is not in R2, and leaves the ref alone", async () => {
    const a = await putBlob("a");
    await cas("refs/x", null, a);
    const ghost = "9".repeat(40);
    const r = await cas("refs/x", a, ghost);
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ ok: false, missing: ghost });
    expect(await (await call("/mem/ref?name=refs/x")).json()).toEqual({ id: a });
    expect((await cas("refs/new", null, ghost)).status).toBe(422);
    expect((await call("/mem/ref?name=refs/new")).status).toBe(404);
  });

  it("lets exactly one of two concurrent CAS from the same expected value win", async () => {
    const base = await putBlob("base");
    await cas("refs/race", null, base);
    for (let round = 0; round < 5; round++) {
      const cur = await readAs(await call("/mem/ref?name=refs/race"), shape<{ id: string }>({ id: isString }));
      const x = await putBlob(`x${round}`);
      const y = await putBlob(`y${round}`);
      const results = await Promise.all([cas("refs/race", cur.id, x), cas("refs/race", cur.id, y)]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409]);
      const loser = results.find((r) => r.status === 409);
      if (loser === undefined) throw new Error("no CAS lost");
      const winnerId = results[0]!.status === 200 ? x : y;
      expect(await loser.json()).toEqual({ ok: false, current: winnerId });
      expect(await (await call("/mem/ref?name=refs/race")).json()).toEqual({ id: winnerId });
    }
  });

  it("rejects bad ref names with 400", async () => {
    const a = await putBlob("a");
    const bad = ["heads/main", "refs", "refs/a..b", "refs/a b", "refs/a\u0001b", "refs/a\nb", "refs/a\u007fb", ""];
    for (const name of bad) {
      expect((await cas(name, null, a)).status, `cas ${JSON.stringify(name)}`).toBe(400);
      expect(
        (await call("/mem/ref?name=" + encodeURIComponent(name))).status,
        `get ${JSON.stringify(name)}`,
      ).toBe(400);
    }
    expect((await call("/mem/ref")).status).toBe(400);
    expect((await postJson("/mem/cas", { name: "refs/x", expected: "nope", new: a })).status).toBe(400);
    expect((await postJson("/mem/cas", { name: "refs/x", expected: null, new: "nope" })).status).toBe(400);
    expect((await postJson("/mem/cas", { name: "refs/x", new: a })).status).toBe(400);
  });

  it("lists refs by prefix", async () => {
    const a = await putBlob("a");
    const b = await putBlob("b");
    await cas("refs/agents/one", null, a);
    await cas("refs/agents/two", null, b);
    await cas("refs/notes/summaries/c1", null, a);

    const agents = await (await call("/mem/refs?prefix=" + encodeURIComponent("refs/agents/"))).json();
    expect(agents).toEqual({ refs: { "refs/agents/one": a, "refs/agents/two": b } });
    const notes = await (await call("/mem/refs?prefix=refs/notes/")).json();
    expect(notes).toEqual({ refs: { "refs/notes/summaries/c1": a } });
    const none = await (await call("/mem/refs?prefix=refs/zzz/")).json();
    expect(none).toEqual({ refs: {} });
    const all: unknown = await (await call("/mem/refs?prefix=refs/")).json();
    expect(all).toEqual({
      refs: { "refs/agents/one": a, "refs/agents/two": b, "refs/notes/summaries/c1": a },
    });
    expect((await call("/mem/refs?prefix=" + encodeURIComponent("refs/a b"))).status).toBe(400);
  });
});
