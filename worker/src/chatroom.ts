import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import type { InMessage } from "./types";
import { buildWebhookBody } from "./preview";
import { intVar } from "./util";

const SEEN_TTL_SECONDS = 7 * 24 * 3600;
const PRUNE_EVERY_SECONDS = 3600;
const TELEGRAM_LIMIT = 4096;
const WEBHOOK_TIMEOUT_MS = 25_000;
const DELETE_CHUNK = 128;
const CLOSING_PUSHBACK_MS = 30_000;

interface TurnRec {
  turnId: string;
  updateIds: number[];
  attempt: number;
  openedAt: number;
}

export interface CloseBody {
  reply: string | null;
  view: string;
  head: string;
}

export interface CloseResult {
  closed: boolean;
  nextTurn?: boolean;
  /** Turn the caller must deliver (via `deliver`) once it has responded. */
  deliver?: string | null;
  /** Set when Telegram refused the reply; the turn stays open. */
  error?: string;
}

const pad = (n: number): string => String(n).padStart(16, "0");

/** Splits into parts of at most `limit` UTF-16 units, never inside a surrogate pair. */
export function splitReply(text: string, limit = TELEGRAM_LIMIT): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + limit, text.length);
    if (end < text.length) {
      const c = text.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end -= 1;
    }
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}

/** One instance per chat, named `chat:<chatId>`. */
export class ChatRoom extends DurableObject<Env> {
  private closing = new Set<string>();

  /**
   * Stores a message. Returns the id of a newly opened turn that the caller
   * must pass to `deliver` (outside the request path), else null.
   */
  async ingest(chatId: string, msg: InMessage): Promise<{ accepted: boolean; deliver: string | null }> {
    const st = this.ctx.storage;
    const seenKey = `seen:${pad(msg.updateId)}`;
    if ((await st.get(seenKey)) !== undefined) return { accepted: false, deliver: null };
    await st.put({
      [seenKey]: Math.floor(Date.now() / 1000),
      [`inbox:${pad(msg.updateId)}`]: msg,
      chat: chatId,
    });
    await this.pruneSeen();
    let deliver: string | null = null;
    if ((await st.get("turn")) === undefined) {
      deliver = (await this.openTurn(1))?.turnId ?? null;
    }
    return { accepted: true, deliver };
  }

  async getTurn(): Promise<{ turnId: string; messages: InMessage[] } | null> {
    const turn = await this.ctx.storage.get<TurnRec>("turn");
    if (turn === undefined) return null;
    return { turnId: turn.turnId, messages: await this.messagesFor(turn.updateIds) };
  }

  /** POSTs the routine webhook for an open turn. A non-200 keeps the turn and schedules a retry alarm. */
  async deliver(turnId: string): Promise<boolean> {
    const st = this.ctx.storage;
    const turn = await st.get<TurnRec>("turn");
    if (turn === undefined || turn.turnId !== turnId) return false;
    const [chat, head, messages] = await Promise.all([
      st.get<string>("chat"),
      st.get<string>("head"),
      this.messagesFor(turn.updateIds),
    ]);
    // The Bot sees only the start of the body: send a bounded preview, no memory.
    const body = buildWebhookBody(
      { turnId, chat: Number(chat), head: head ?? null, attempt: turn.attempt },
      messages,
      intVar(this.env.WEBHOOK_BODY_CHARS, 3500),
    );
    let ok = false;
    let detail = "";
    try {
      const res = await fetch(this.env.GROK_WEBHOOK_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.env.GROK_WEBHOOK_KEY}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      ok = res.status === 200;
      if (!ok) detail = `status ${res.status}`;
      await res.body?.cancel().catch(() => undefined);
    } catch (e) {
      detail = e instanceof Error ? e.message : String(e);
    }
    if (!ok) {
      console.error(JSON.stringify({ event: "webhook_failed", chat, turnId, attempt: turn.attempt, detail }));
      // Keep the turn (its messages must not be stranded); the alarm retries it.
      const cur = await st.get<TurnRec>("turn");
      if (cur !== undefined && cur.turnId === turnId) {
        await st.setAlarm(Date.now() + intVar(this.env.WEBHOOK_RETRY_SECONDS, 60) * 1000);
      }
    }
    return ok;
  }

  async close(turnId: string, body: CloseBody): Promise<CloseResult> {
    const st = this.ctx.storage;
    const turn = await st.get<TurnRec>("turn");
    if (turn === undefined || turn.turnId !== turnId || this.closing.has(turnId)) {
      return { closed: false };
    }
    this.closing.add(turnId);
    try {
      if (body.reply !== null && body.reply !== "") {
        const chat = await st.get<string>("chat");
        if (chat === undefined) throw new Error("turn open without a chat");
        const sentKey = `sent:${turnId}`;
        const already = (await st.get<number>(sentKey)) ?? 0;
        for (const [i, part] of splitReply(body.reply).entries()) {
          if (i < already) continue;
          if (!(await this.sendTelegram(chat, part))) {
            return { closed: false, error: "telegram send failed" };
          }
          await st.put(sentKey, i + 1);
        }
      }
      // Re-read: the alarm may have run during the sends.
      const cur = await st.get<TurnRec>("turn");
      if (cur === undefined || cur.turnId !== turnId) return { closed: false };
      await st.put({ view: body.view, head: body.head });
      const inboxKeys = cur.updateIds.map((id) => `inbox:${pad(id)}`);
      for (let i = 0; i < inboxKeys.length; i += DELETE_CHUNK) {
        await st.delete(inboxKeys.slice(i, i + DELETE_CHUNK));
      }
      await st.delete(["turn", `sent:${turnId}`]);
      await st.deleteAlarm();
      const next = await this.openTurn(1);
      return { closed: true, nextTurn: next !== null, deliver: next?.turnId ?? null };
    } finally {
      this.closing.delete(turnId);
    }
  }

  /**
   * Turn timeout, or retry after a failed webhook POST: clear the turn and retry
   * with the same messages up to MAX_ATTEMPTS. A close that is still sending
   * its reply to Telegram postpones the alarm instead.
   */
  override async alarm(): Promise<void> {
    const st = this.ctx.storage;
    const turn = await st.get<TurnRec>("turn");
    if (turn === undefined) return;
    if (this.closing.has(turn.turnId)) {
      await st.setAlarm(Date.now() + CLOSING_PUSHBACK_MS);
      return;
    }
    await st.delete("turn");
    const max = intVar(this.env.MAX_ATTEMPTS, 3);
    if (turn.attempt >= max) {
      console.error(JSON.stringify({ event: "turn_gave_up", turnId: turn.turnId, attempt: turn.attempt }));
      return;
    }
    const next = await this.openTurn(turn.attempt + 1, turn.updateIds);
    if (next !== null) await this.deliver(next.turnId);
  }

  private async openTurn(attempt: number, updateIds?: number[]): Promise<TurnRec | null> {
    const st = this.ctx.storage;
    let ids = updateIds;
    if (ids === undefined) {
      const keys = await st.list({ prefix: "inbox:" });
      ids = [...keys.keys()].map((k) => Number(k.slice("inbox:".length)));
    }
    if (ids.length === 0) return null;
    const turn: TurnRec = { turnId: crypto.randomUUID(), updateIds: ids, attempt, openedAt: Date.now() };
    await st.put("turn", turn);
    const timeout = intVar(this.env.TURN_TIMEOUT_SECONDS, 900);
    await st.setAlarm(Date.now() + timeout * 1000);
    return turn;
  }

  private async messagesFor(ids: number[]): Promise<InMessage[]> {
    const got = await this.ctx.storage.get<InMessage>(ids.map((id) => `inbox:${pad(id)}`));
    return ids.map((id) => got.get(`inbox:${pad(id)}`)).filter((m): m is InMessage => m !== undefined);
  }

  private async sendTelegram(chatId: string, text: string): Promise<boolean> {
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: Number(chatId), text }),
      });
      const ok = res.ok;
      if (!ok) console.error(JSON.stringify({ event: "telegram_failed", chatId, status: res.status }));
      await res.body?.cancel().catch(() => undefined);
      return ok;
    } catch (e) {
      console.error(JSON.stringify({ event: "telegram_failed", chatId, error: String(e) }));
      return false;
    }
  }

  /** Drops dedupe entries older than 7 days (update ids grow with time), at most hourly. */
  private async pruneSeen(): Promise<void> {
    const st = this.ctx.storage;
    const now = Math.floor(Date.now() / 1000);
    const last = (await st.get<number>("lastPrune")) ?? 0;
    if (now - last < PRUNE_EVERY_SECONDS) return;
    await st.put("lastPrune", now);
    for (;;) {
      const batch = await st.list<number>({ prefix: "seen:", limit: 500 });
      const expired = [...batch].filter(([, ts]) => now - ts > SEEN_TTL_SECONDS).map(([k]) => k);
      for (let i = 0; i < expired.length; i += DELETE_CHUNK) {
        await st.delete(expired.slice(i, i + DELETE_CHUNK));
      }
      if (expired.length < batch.size || batch.size === 0) return;
    }
  }
}
