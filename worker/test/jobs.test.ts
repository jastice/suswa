import { createMessageBatch, getQueueResult, createExecutionContext, reset } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { arrayOf, isUnknown, shape } from "../src/check";
import type { AiInput, Env } from "../src/env";
import type { JobMessage } from "../src/types";
import { appEnv, postJson, readAs, sha256, TOKEN } from "./helpers";

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const MODEL = "@cf/meta/llama-3.1-8b-instruct";
const enc = new TextEncoder();

async function spec(n: number, over: Partial<{ model: string; compactor: string; system: string; prompt: string }> = {}) {
  const compactor = over.compactor ?? "ab".repeat(20);
  const system = over.system ?? `system ${n}`;
  const prompt = over.prompt ?? `prompt ${n} ✓`;
  const key = await sha256(enc.encode(`${compactor}\0${system}\0${prompt}`));
  return { key, compactor, model: over.model ?? MODEL, system, prompt };
}

/** The Worker with a recording queue producer and a scripted AI binding. */
function harness(run: (model: string, input: AiInput) => Promise<unknown> = async () => ({ response: "summary" })) {
  const sent: JobMessage[][] = [];
  const AI = { run: vi.fn(run) };
  const JOBS = {
    send: vi.fn(),
    sendBatch: vi.fn(async (msgs: { body: JobMessage }[]) => {
      sent.push(msgs.map((m) => m.body));
    }),
  };
  const env: Env = { ...appEnv, AI, JOBS };
  const ctx = createExecutionContext();
  const post = (path: string, body: unknown) =>
    worker.fetch(
      new Request(`https://worker.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
      }),
      env,
      ctx,
    );
  const consume = async (...msgs: { key: string; attempts?: number }[]) => {
    const batch = createMessageBatch<JobMessage>(
      "agentmem-jobs",
      msgs.map((m: { key: string; attempts?: number }, i: number) => ({ id: `m${i}`, timestamp: new Date(), attempts: m.attempts ?? 1, body: { key: m.key } })),
    );
    const c = createExecutionContext();
    await worker.queue(batch, env);
    return getQueueResult(batch, c);
  };
  return { sent, AI, JOBS, post, consume };
}

const isResults = shape<{ results: unknown[] }>({ results: arrayOf(isUnknown) });

const status = async (post: ReturnType<typeof harness>["post"], keys: string[]) =>
  (await readAs(await post("/jobs/status", { keys }), isResults)).results;

describe("POST /jobs", () => {
  it("queues new jobs and records them pending", async () => {
    const h = harness();
    const jobs = [await spec(1), await spec(2)];
    const r = await h.post("/jobs", { jobs });
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ queued: 2 });
    expect(h.sent).toEqual([[{ key: jobs[0]!.key }, { key: jobs[1]!.key }]]);
    expect(await status(h.post, jobs.map((j) => j.key))).toEqual([
      { key: jobs[0]!.key, status: "pending" },
      { key: jobs[1]!.key, status: "pending" },
    ]);
  });

  it("queues the same jobs only once", async () => {
    const h = harness();
    const a = await spec(1);
    const b = await spec(2);
    expect(await (await h.post("/jobs", { jobs: [a, a] })).json()).toEqual({ queued: 1 });
    expect(await (await h.post("/jobs", { jobs: [a, b] })).json()).toEqual({ queued: 1 });
    expect(await (await h.post("/jobs", { jobs: [a, b] })).json()).toEqual({ queued: 0 });
    expect(h.sent).toEqual([[{ key: a.key }], [{ key: b.key }]]);
  });

  it("rejects a bad key, with nothing queued", async () => {
    const h = harness();
    const good = await spec(1);
    const tampered = { ...(await spec(2)), prompt: "other prompt" };
    expect((await h.post("/jobs", { jobs: [good, tampered] })).status).toBe(400);
    expect((await h.post("/jobs", { jobs: [{ ...good, key: "xyz" }] })).status).toBe(400);
    expect((await h.post("/jobs", { jobs: [{ ...good, key: good.key.toUpperCase() }] })).status).toBe(400);
    expect((await h.post("/jobs", { jobs: [{ ...good, compactor: "00" }] })).status).toBe(400);
    expect((await h.post("/jobs", { jobs: [{ ...good, prompt: 5 }] })).status).toBe(400);
    expect((await h.post("/jobs", { jobs: "nope" })).status).toBe(400);
    expect(h.sent).toEqual([]);
    expect(await status(h.post, [good.key])).toEqual([{ key: good.key, status: "unknown" }]);
  });

  it("rejects a model that is not in SUMMARY_MODELS", async () => {
    const h = harness();
    const j = await spec(1, { model: "@cf/evil/model" });
    expect((await h.post("/jobs", { jobs: [j] })).status).toBe(400);
    expect(h.sent).toEqual([]);
    // the second allowlisted model is fine
    const ok = await spec(2, { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
    expect((await h.post("/jobs", { jobs: [ok] })).status).toBe(202);
  });

  it("uses the documented key: sha256 of compactor 0x00 system 0x00 prompt", async () => {
    // fixed vector, checked against the contract formula independently of the Worker
    const j = { compactor: "cafe", system: "s", prompt: "p" };
    const expected = await sha256(new Uint8Array([0x63, 0x61, 0x66, 0x65, 0, 0x73, 0, 0x70]));
    expect((await spec(0, j)).key).toBe(expected);
    const h = harness();
    expect((await h.post("/jobs", { jobs: [await spec(0, j)] })).status).toBe(202);
  });

  it("removes its records when the queue refuses them, so a retry requeues", async () => {
    const h = harness();
    h.JOBS.sendBatch.mockRejectedValueOnce(new Error("queue down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const j = await spec(1);
    expect((await h.post("/jobs", { jobs: [j] })).status).toBe(500);
    expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "unknown" }]);
    expect(await (await h.post("/jobs", { jobs: [j] })).json()).toEqual({ queued: 1 });
  });
});

describe("queue consumer", () => {
  it("runs the model with the contract input and stores done", async () => {
    const h = harness(async () => ({ response: "A fine summary." }));
    const j = await spec(1);
    await h.post("/jobs", { jobs: [j] });
    const result = await h.consume({ key: j.key });
    expect(result.explicitAcks).toEqual(["m0"]);
    expect(h.AI.run).toHaveBeenCalledWith(MODEL, {
      messages: [
        { role: "system", content: j.system },
        { role: "user", content: j.prompt },
      ],
      max_tokens: 512,
    });
    expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "done", text: "A fine summary." }]);
    // finished jobs are not run again
    await h.consume({ key: j.key });
    expect(h.AI.run).toHaveBeenCalledTimes(1);
    const rec: unknown = await (await appEnv.MEM.get(`jobs/${j.key}`))!.json();
    expect(rec).toEqual({ status: "done", text: "A fine summary.", model: MODEL, finishedAt: expect.any(Number) });
  });

  it("accepts the OpenAI-style response shape too", async () => {
    const h = harness(async () => ({ choices: [{ message: { content: "chat style" } }] }));
    const j = await spec(1);
    await h.post("/jobs", { jobs: [j] });
    await h.consume({ key: j.key });
    expect((await status(h.post, [j.key]))[0]).toMatchObject({ status: "done", text: "chat style" });
  });

  it("retries a transient error and stores failed once the Queue's retries are spent", async () => {
    const h = harness(async () => {
      throw new Error("AiError: capacity");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const j = await spec(1);
    await h.post("/jobs", { jobs: [j] });

    for (const attempts of [1, 2, 3]) {
      const r = await h.consume({ key: j.key, attempts });
      expect(r.retryMessages.map((m: { msgId: string }) => m.msgId)).toEqual(["m0"]);
      expect(r.explicitAcks).toEqual([]);
      expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "pending" }]);
    }
    const last = await h.consume({ key: j.key, attempts: 4 });
    expect(last.retryMessages).toEqual([]);
    expect(last.explicitAcks).toEqual(["m0"]);
    expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "failed", error: "AiError: capacity" }]);

  });

  it("re-queues a failed job when it is posted again; pending and done are skipped", async () => {
    let fail = true;
    const h = harness(async () => {
      if (fail) throw new Error("AiError: capacity");
      return { response: "now it works" };
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const j = await spec(1);
    const other = await spec(2);
    await h.post("/jobs", { jobs: [j, other] });
    await h.consume({ key: j.key, attempts: 4 });
    expect((await status(h.post, [j.key]))[0]).toMatchObject({ status: "failed" });

    // pending (other) is skipped, failed (j) is queued again
    expect(await (await h.post("/jobs", { jobs: [j, other] })).json()).toEqual({ queued: 1 });
    expect(h.sent.at(-1)).toEqual([{ key: j.key }]);
    expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "pending" }]);

    fail = false;
    await h.consume({ key: j.key });
    expect(await status(h.post, [j.key])).toEqual([{ key: j.key, status: "done", text: "now it works" }]);
    // done is skipped
    expect(await (await h.post("/jobs", { jobs: [j] })).json()).toEqual({ queued: 0 });
  });

  it("recovers when a retry succeeds", async () => {
    let n = 0;
    const h = harness(async () => {
      if (++n === 1) throw new Error("blip");
      return { response: "second time lucky" };
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const j = await spec(1);
    await h.post("/jobs", { jobs: [j] });
    expect((await h.consume({ key: j.key, attempts: 1 })).retryMessages).toHaveLength(1);
    expect((await h.consume({ key: j.key, attempts: 2 })).explicitAcks).toEqual(["m0"]);
    expect((await status(h.post, [j.key]))[0]).toMatchObject({ status: "done", text: "second time lucky" });
  });

  it("treats an empty model answer as an error", async () => {
    const h = harness(async () => ({ usage: {} }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const j = await spec(1);
    await h.post("/jobs", { jobs: [j] });
    await h.consume({ key: j.key, attempts: 4 });
    expect((await status(h.post, [j.key]))[0]).toMatchObject({ status: "failed", error: "model returned no text" });
  });

  it("acks messages for unknown keys without running the model", async () => {
    const h = harness();
    const r = await h.consume({ key: "d".repeat(64) });
    expect(r.explicitAcks).toEqual(["m0"]);
    expect(h.AI.run).not.toHaveBeenCalled();
  });
});

describe("POST /jobs/status", () => {
  it("answers in order, including unknown keys and mixed states", async () => {
    const h = harness(async (_m, input) => {
      if (input.messages[1]!.content.includes("prompt 2")) throw new Error("bad input");
      return { response: `ok ${input.messages[1]!.content}` };
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const [a, b, c] = [await spec(1), await spec(2), await spec(3)];
    await h.post("/jobs", { jobs: [a, b, c] });
    await h.consume({ key: a.key });
    await h.consume({ key: b.key, attempts: 4 });
    const unknown = "e".repeat(64);
    const results = await status(h.post, [c.key, unknown, b.key, a.key, a.key]);
    expect(results).toEqual([
      { key: c.key, status: "pending" },
      { key: unknown, status: "unknown" },
      { key: b.key, status: "failed", error: "bad input" },
      { key: a.key, status: "done", text: "ok prompt 1 ✓" },
      { key: a.key, status: "done", text: "ok prompt 1 ✓" },
    ]);
  });

  it("rejects malformed key lists and handles an empty one", async () => {
    const h = harness();
    expect((await h.post("/jobs/status", { keys: ["short"] })).status).toBe(400);
    expect((await h.post("/jobs/status", { keys: [1] })).status).toBe(400);
    expect((await h.post("/jobs/status", {})).status).toBe(400);
    expect(await status(h.post, [])).toEqual([]);
  });
});
