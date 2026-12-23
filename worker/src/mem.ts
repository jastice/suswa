import { arrayOf, isString } from "./check";
import type { Env } from "./env";
import { RefStore } from "./refstore";
import {
  bad,
  ID_RE,
  isObject,
  json,
  readBody,
  readJson,
  sha1Hex,
} from "./util";

export const MAX_BATCH_GET = 256;
const MISSING = 0xffffffff;

export function validRefName(name: string): boolean {
  return (
    name.startsWith("refs/") &&
    name.length <= 1000 &&
    !name.includes("..") &&
    // eslint-disable-next-line no-control-regex
    !/[\x00-\x1f\x7f ]/.test(name)
  );
}

function validRefPrefix(p: string): boolean {
  // eslint-disable-next-line no-control-regex
  return p.length <= 1000 && !p.includes("..") && !/[\x00-\x1f\x7f ]/.test(p);
}

/** Splits 4-byte-big-endian-length-prefixed records; null if malformed. */
export function parseFrames(b: Uint8Array): Uint8Array[] | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Uint8Array[] = [];
  let off = 0;
  while (off < b.length) {
    if (off + 4 > b.length) return null;
    const len = dv.getUint32(off);
    off += 4;
    if (len === MISSING || off + len > b.length) return null;
    out.push(b.subarray(off, off + len));
    off += len;
  }
  return out;
}

/** `null` records are written as length 0xFFFFFFFF with no bytes. */
export function encodeFrames(records: (Uint8Array | null)[]): Uint8Array {
  let size = 0;
  for (const r of records) size += 4 + (r?.length ?? 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  let off = 0;
  for (const r of records) {
    if (r === null) {
      dv.setUint32(off, MISSING);
      off += 4;
    } else {
      dv.setUint32(off, r.length);
      out.set(r, off + 4);
      off += 4 + r.length;
    }
  }
  return out;
}

function refs(env: Env): DurableObjectStub<RefStore> {
  return env.REFS.get(env.REFS.idFromName("refs"));
}

function checkId(id: string): void {
  if (!ID_RE.test(id)) throw bad("object id must be 40 lowercase hex characters");
}

export async function handleMem(req: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method;

  const segment = /^\/mem\/object\/([^/]+)$/.exec(path)?.[1];
  if (segment !== undefined) {
    const id = decodeURIComponent(segment);
    if (method === "GET") {
      checkId(id);
      const o = await env.MEM.get(`objects/${id}`);
      if (o === null) return json(404, { error: "not found" });
      return new Response(o.body, { headers: { "content-type": "application/octet-stream" } });
    }
    if (method === "PUT") {
      checkId(id);
      const bytes = await readBody(req);
      if ((await sha1Hex(bytes)) !== id) throw bad("sha1 of body does not match id");
      await env.MEM.put(`objects/${id}`, bytes);
      return json(200, { id });
    }
    return json(405, { error: "method not allowed" });
  }

  if (path === "/mem/objects") {
    if (method !== "POST") return json(405, { error: "method not allowed" });
    const records = parseFrames(await readBody(req));
    if (records === null) throw bad("malformed frames");
    const ids = await Promise.all(records.map((r) => sha1Hex(r)));
    await Promise.all(records.map((r, i) => env.MEM.put(`objects/${ids[i]}`, r)));
    return json(200, { ids });
  }

  if (path === "/mem/objects/get") {
    if (method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body) || !Array.isArray(body.ids)) throw bad("expected {\"ids\":[...]}");
    const ids: unknown[] = body.ids;
    if (ids.length > MAX_BATCH_GET) throw bad(`at most ${MAX_BATCH_GET} ids`);
    if (!arrayOf(isString)(ids)) throw bad("ids must be strings");
    ids.forEach(checkId);
    const records = await Promise.all(
      ids.map(async (id) => {
        const o = await env.MEM.get(`objects/${id}`);
        return o === null ? null : new Uint8Array(await o.arrayBuffer());
      }),
    );
    return new Response(encodeFrames(records), {
      headers: { "content-type": "application/octet-stream" },
    });
  }

  if (path === "/mem/ref") {
    if (method !== "GET") return json(405, { error: "method not allowed" });
    const name = url.searchParams.get("name");
    if (name === null || !validRefName(name)) throw bad("bad ref name");
    const id = await refs(env).get(name);
    if (id === null) return json(404, { error: "not found" });
    return json(200, { id });
  }

  if (path === "/mem/refs") {
    if (method !== "GET") return json(405, { error: "method not allowed" });
    const prefix = url.searchParams.get("prefix") ?? "";
    if (!validRefPrefix(prefix)) throw bad("bad ref prefix");
    return json(200, { refs: await refs(env).list(prefix) });
  }

  if (path === "/mem/cas") {
    if (method !== "POST") return json(405, { error: "method not allowed" });
    const body = await readJson(req);
    if (!isObject(body)) throw bad("expected an object");
    const { name, expected, new: next } = body;
    if (typeof name !== "string" || !validRefName(name)) throw bad("bad ref name");
    if (expected !== null && (typeof expected !== "string" || !ID_RE.test(expected))) {
      throw bad("expected must be an object id or null");
    }
    if (typeof next !== "string" || !ID_RE.test(next)) throw bad("new must be an object id");
    const r = await refs(env).cas(name, expected, next);
    if (r.ok) return json(200, { ok: true });
    if (r.status === 409) return json(409, { ok: false, current: r.current });
    return json(422, { ok: false, missing: r.missing });
  }

  return null;
}
