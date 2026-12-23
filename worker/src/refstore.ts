import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

export type CasResult =
  | { ok: true }
  | { ok: false; status: 409; current: string | null }
  | { ok: false; status: 422; missing: string };

const PREFIX = "ref:";

/** Single instance named "refs": the only place refs live. */
export class RefStore extends DurableObject<Env> {
  async get(name: string): Promise<string | null> {
    return (await this.ctx.storage.get<string>(PREFIX + name)) ?? null;
  }

  async list(prefix: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const entries = await this.ctx.storage.list<string>({ prefix: PREFIX + prefix });
    for (const [k, v] of entries) out[k.slice(PREFIX.length)] = v;
    return out;
  }

  /**
   * Compare-and-set. The R2 existence check of `next` happens first; the read,
   * compare and write then run in one storage transaction with no other I/O.
   */
  async cas(name: string, expected: string | null, next: string): Promise<CasResult> {
    if ((await this.env.MEM.head(`objects/${next}`)) === null) {
      return { ok: false, status: 422, missing: next };
    }
    return await this.ctx.storage.transaction(async (txn): Promise<CasResult> => {
      const current = (await txn.get<string>(PREFIX + name)) ?? null;
      if (current !== expected) return { ok: false, status: 409, current };
      await txn.put(PREFIX + name, next);
      return { ok: true };
    });
  }
}
