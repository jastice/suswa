import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import type { InMessage, NewMessage, Reply } from "./types";
import { buildWebhookBody } from "./preview";
import { intVar } from "./util";

const SEEN_TTL_SECONDS = 7 * 24 * 3600;
const PRUNE_EVERY_SECONDS = 3600;
const REPLY_PAGE = 100;
const WEBHOOK_TIMEOUT_MS = 25_000;
const DELETE_CHUNK = 128;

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
}

const pad = (n: number): string => String(n).padStart(16, "0");

/** One instance per chat, named `chat:<chatId>`. */
export class ChatRoom extends DurableObject<Env> {
  /**
   * Stores a message. Returns the id of a newly opened turn that the caller
   * must pass to `deliver` (outside the request path), else null.
   */
  async ingest(chatId: string, msg: NewMessage): Promise<{ accepted: boolean; deliver: string | null }> {
    const st = this.ctx.storage;
    const seenKey = msg.key === undefined ? undefined : `seen:${msg.key}`;
    if (seenKey !== undefined && (await st.get(seenKey)) !== undefined) return { accepted: false, deliver: null };
    const now = Math.floor(Date.now() / 1000);
    const updateId = ((await st.get<number>("lastUpdateId")) ?? 0) + 1;
    const stored: InMessage = { updateId, from: msg.from, date: now, text: msg.text };
    await st.put({
      ...(seenKey === undefined ? {} : { [seenKey]: now }),
      [`inbox:${pad(updateId)}`]: stored,
      lastUpdateId: updateId,
      chat: chatId,
    });
    await this.prune();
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

  /** Replies with a `seq` above `after`, oldest first, at most REPLY_PAGE. */
  async getReplies(after: number): Promise<Reply[]> {
    const got = await this.ctx.storage.list<Reply>({
      prefix: "reply:",
      startAfter: `reply:${pad(after)}`,
      limit: REPLY_PAGE,
    });
    return [...got.values()];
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
    if (turn === undefined || turn.turnId !== turnId) return { closed: false };
    if (body.reply !== null && body.reply !== "") {
      const seq = ((await st.get<number>("lastReply")) ?? 0) + 1;
      const reply: Reply = { seq, turnId, date: Math.floor(Date.now() / 1000), text: body.reply };
      await st.put({ [`reply:${pad(seq)}`]: reply, lastReply: seq });
    }
    await st.put({ view: body.view, head: body.head });
    const inboxKeys = turn.updateIds.map((id) => `inbox:${pad(id)}`);
    for (let i = 0; i < inboxKeys.length; i += DELETE_CHUNK) {
      await st.delete(inboxKeys.slice(i, i + DELETE_CHUNK));
    }
    await st.delete("turn");
    await st.deleteAlarm();
    const next = await this.openTurn(1);
    return { closed: true, nextTurn: next !== null, deliver: next?.turnId ?? null };
  }

  /**
   * Turn timeout, or retry after a failed webhook POST: clear the turn and retry
   * with the same messages up to MAX_ATTEMPTS.
   */
  override async alarm(): Promise<void> {
    const st = this.ctx.storage;
    const turn = await st.get<TurnRec>("turn");
    if (turn === undefined) return;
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

  /** Drops dedupe entries and replies older than 7 days, at most hourly. */
  private async prune(): Promise<void> {
    const st = this.ctx.storage;
    const now = Math.floor(Date.now() / 1000);
    const last = (await st.get<number>("lastPrune")) ?? 0;
    if (now - last < PRUNE_EVERY_SECONDS) return;
    await st.put("lastPrune", now);
    const drop = async (keys: string[]): Promise<void> => {
      for (let i = 0; i < keys.length; i += DELETE_CHUNK) {
        await st.delete(keys.slice(i, i + DELETE_CHUNK));
      }
    };
    const old = (ts: number): boolean => now - ts > SEEN_TTL_SECONDS;
    let after = "seen:";
    for (;;) {
      const batch = await st.list<number>({ prefix: "seen:", startAfter: after, limit: 500 });
      await drop([...batch].filter(([, ts]) => old(ts)).map(([k]) => k));
      const lastKey = [...batch.keys()].at(-1);
      if (lastKey === undefined) break;
      after = lastKey;
    }
    // Replies are keyed in the order they were made, so the old ones come first.
    for (;;) {
      const batch = await st.list<Reply>({ prefix: "reply:", limit: 500 });
      const expired = [...batch].filter(([, r]) => old(r.date)).map(([k]) => k);
      await drop(expired);
      if (expired.length < batch.size || batch.size === 0) return;
    }
  }
}
