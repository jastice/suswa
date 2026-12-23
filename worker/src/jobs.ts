import { arrayOf, isNumber, isString, literal, shape } from "./check";
import type { Env } from "./env";
import type { JobMessage, JobRecord, JobSpec } from "./types";
import { bad, intVar, isObject, json, KEY_RE, readJson, sha256Hex, utf8 } from "./util";

/** Keep in step with `max_retries` of the consumer in wrangler.toml. */
export const QUEUE_MAX_RETRIES = 3;
export const MAX_STATUS_KEYS = 1000;
const SEND_BATCH = 100;

export function allowedModels(env: Env): string[] {
  return env.SUMMARY_MODELS.split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** SHA-256 of compactor || 0x00 || system || 0x00 || prompt, all UTF-8. */
export async function jobKey(compactor: string, system: string, prompt: string): Promise<string> {
  const parts = [utf8(compactor), new Uint8Array([0]), utf8(system), new Uint8Array([0]), utf8(prompt)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return sha256Hex(out);
}

async function parseSpec(v: unknown, models: string[]): Promise<JobSpec> {
  if (!isObject(v)) throw bad("job must be an object");
  const { key, compactor, model, system, prompt } = v;
  if (
    typeof key !== "string" ||
    typeof compactor !== "string" ||
    typeof model !== "string" ||
    typeof system !== "string" ||
    typeof prompt !== "string"
  ) {
    throw bad("job fields key, compactor, model, system, prompt must be strings");
  }
  if (!KEY_RE.test(key)) throw bad("job key must be 64 lowercase hex characters");
  if (!models.includes(model)) throw bad(`model not allowed: ${model}`);
  if ((await jobKey(compactor, system, prompt)) !== key) throw bad(`job key mismatch: ${key}`);
  return { key, compactor, model, system, prompt };
}

const isPending = shape<Extract<JobRecord, { status: "pending" }>>({
  status: literal("pending"),
  queuedAt: isNumber,
  model: isString,
  system: isString,
  prompt: isString,
});
const isDone = shape<Extract<JobRecord, { status: "done" }>>({
  status: literal("done"),
  text: isString,
  model: isString,
  finishedAt: isNumber,
});
const isFailed = shape<Extract<JobRecord, { status: "failed" }>>({
  status: literal("failed"),
  error: isString,
  finishedAt: isNumber,
});

async function parseRecord(key: string, o: R2ObjectBody): Promise<JobRecord> {
  const v: unknown = await o.json();
  if (isPending(v) || isDone(v) || isFailed(v)) return v;
  throw new Error(`corrupt job record: ${key}`);
}

async function readRecord(env: Env, key: string): Promise<JobRecord | null> {
  const o = await env.MEM.get(`jobs/${key}`);
  if (o === null) return null;
  return parseRecord(key, o);
}

export async function handleJobs(req: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/jobs") {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body) || !Array.isArray(body.jobs)) throw bad("expected {\"jobs\":[...]}");
    const models = allowedModels(env);
    const specs: JobSpec[] = [];
    const seen = new Set<string>();
    const jobs: unknown[] = body.jobs;
    for (const j of jobs) {
      const spec = await parseSpec(j, models);
      if (seen.has(spec.key)) continue;
      seen.add(spec.key);
      specs.push(spec);
    }
    // Record as pending only if absent (R2 conditional put), then queue the key.
    const created: string[] = [];
    for (const s of specs) {
      const rec: JobRecord = {
        status: "pending",
        queuedAt: Math.floor(Date.now() / 1000),
        model: s.model,
        system: s.system,
        prompt: s.prompt,
      };
      const r = await env.MEM.put(`jobs/${s.key}`, JSON.stringify(rec), {
        onlyIf: { etagDoesNotMatch: "*" },
      });
      if (r !== null) {
        created.push(s.key);
        continue;
      }
      // Known key: only a failed one is re-queued (pending and done are skipped).
      const existing = await env.MEM.get(`jobs/${s.key}`);
      if (existing === null) continue;
      if ((await parseRecord(s.key, existing)).status !== "failed") continue;
      const re = await env.MEM.put(`jobs/${s.key}`, JSON.stringify(rec), {
        onlyIf: { etagMatches: existing.etag },
      });
      if (re !== null) created.push(s.key);
    }
    try {
      for (let i = 0; i < created.length; i += SEND_BATCH) {
        const msgs = created
          .slice(i, i + SEND_BATCH)
          .map((key): MessageSendRequest<JobMessage> => ({ body: { key } }));
        await env.JOBS.sendBatch(msgs);
      }
    } catch (e) {
      // Do not leave records that nothing will ever process: a retry must requeue.
      await Promise.all(created.map((k) => env.MEM.delete(`jobs/${k}`)));
      throw e;
    }
    return json(202, { queued: created.length });
  }

  if (url.pathname === "/jobs/status") {
    if (req.method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body) || !Array.isArray(body.keys)) throw bad("expected {\"keys\":[...]}");
    const keys: unknown[] = body.keys;
    if (keys.length > MAX_STATUS_KEYS) throw bad(`at most ${MAX_STATUS_KEYS} keys`);
    if (!arrayOf(isString)(keys) || !keys.every((k) => KEY_RE.test(k))) {
      throw bad("keys must be 64 lowercase hex strings");
    }
    const results = await Promise.all(
      keys.map(async (key) => {
        const rec = await readRecord(env, key);
        if (rec === null) return { key, status: "unknown" };
        if (rec.status === "done") return { key, status: "done", text: rec.text };
        if (rec.status === "failed") return { key, status: "failed", error: rec.error };
        return { key, status: "pending" };
      }),
    );
    return json(200, { results });
  }

  return null;
}

function extractText(res: unknown): string {
  if (typeof res === "string") return res;
  if (isObject(res)) {
    if (typeof res.response === "string") return res.response;
    const choices = res.choices;
    if (Array.isArray(choices) && isObject(choices[0]) && isObject(choices[0].message)) {
      const c = choices[0].message.content;
      if (typeof c === "string") return c;
    }
    if (isObject(res.result) && typeof res.result.response === "string") return res.result.response;
  }
  throw new Error("model returned no text");
}

async function writeRecord(env: Env, key: string, rec: JobRecord): Promise<void> {
  await env.MEM.put(`jobs/${key}`, JSON.stringify(rec));
}

/** Runs one job. Throws on transient failure; permanent failures are recorded. */
async function runJob(env: Env, key: string): Promise<void> {
  const rec = await readRecord(env, key);
  if (rec === null || rec.status !== "pending") return;
  if (!allowedModels(env).includes(rec.model)) {
    await writeRecord(env, key, {
      status: "failed",
      error: `model not allowed: ${rec.model}`,
      finishedAt: Math.floor(Date.now() / 1000),
    });
    return;
  }
  const res = await env.AI.run(
    rec.model,
    {
      messages: [
        { role: "system", content: rec.system },
        { role: "user", content: rec.prompt },
      ],
      max_tokens: intVar(env.SUMMARY_MAX_TOKENS, 512),
    },
  );
  const text = extractText(res);
  await writeRecord(env, key, {
    status: "done",
    text,
    model: rec.model,
    finishedAt: Math.floor(Date.now() / 1000),
  });
}

/** Queue consumer. Transient errors are retried by the Queue; the last attempt records failure. */
export async function handleQueue(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    const key = msg.body?.key;
    if (typeof key !== "string" || !KEY_RE.test(key)) {
      msg.ack();
      continue;
    }
    try {
      await runJob(env, key);
      msg.ack();
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ event: "job_error", key, attempt: msg.attempts, error }));
      if (msg.attempts > QUEUE_MAX_RETRIES) {
        try {
          await writeRecord(env, key, {
            status: "failed",
            error,
            finishedAt: Math.floor(Date.now() / 1000),
          });
          msg.ack();
          continue;
        } catch {
          // fall through to a retry
        }
      }
      msg.retry({ delaySeconds: Math.min(30 * msg.attempts, 300) });
    }
  }
}
