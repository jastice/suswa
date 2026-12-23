import type { InMessage } from "./types";

export const MIN_PREVIEW = 200;
const ELLIPSIS = "…";

export interface WebhookBody {
  turnId: string;
  chat: number;
  head: string | null;
  attempt: number;
  truncated: boolean;
  messages: { from: string; text: string }[];
}

type Base = Omit<WebhookBody, "truncated" | "messages">;

function make(base: Base, truncated: boolean, messages: { from: string; text: string }[]): WebhookBody {
  return { turnId: base.turnId, chat: base.chat, head: base.head, attempt: base.attempt, truncated, messages };
}

const size = (b: WebhookBody): number => JSON.stringify(b).length;

/** `text` cut to about `n` UTF-16 units including the ellipsis (keeps a surrogate pair whole, so it may be n+1). */
function shorten(text: string, n: number): string {
  let keep = Math.max(0, n - ELLIPSIS.length);
  if (keep > 0 && keep < text.length) {
    const c = text.charCodeAt(keep - 1);
    if (c >= 0xd800 && c <= 0xdbff) keep += 1;
  }
  return text.slice(0, keep) + ELLIPSIS;
}

/**
 * Builds the routine webhook body so that `JSON.stringify(body).length <= limit`.
 * Shortens texts newest first (not below MIN_PREVIEW), then drops the oldest
 * messages; the last message may go below MIN_PREVIEW only if it must.
 */
export function buildWebhookBody(base: Base, all: InMessage[], limit: number): WebhookBody {
  const msgs = all.map((m) => ({ from: m.from, text: m.text }));
  const full = make(base, false, msgs);
  if (size(full) <= limit) return full;

  let list = msgs;
  const body = (): WebhookBody => make(base, true, list);

  // Shorten newest first, as little as needed, down to MIN_PREVIEW characters.
  for (let i = list.length - 1; i >= 0 && size(body()) > limit; i--) {
    const orig = (list[i] as { from: string; text: string }).text;
    if (orig.length <= MIN_PREVIEW) continue;
    const at = (n: number): void => {
      list = list.map((m, j) => (j === i ? { from: m.from, text: shorten(orig, n) } : m));
    };
    let lo = MIN_PREVIEW; // always acceptable as a stopping point
    let hi = orig.length - 1; // candidate lengths lo..hi
    at(hi);
    if (size(body()) <= limit) continue;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      at(mid);
      if (size(body()) <= limit) lo = mid;
      else hi = mid - 1;
    }
    at(lo);
  }

  // Still too big: drop the oldest messages (keeping at least the newest).
  while (list.length > 1 && size(body()) > limit) list = list.slice(1);

  // One message left: cut it below MIN_PREVIEW if even that does not fit.
  if (size(body()) > limit && list.length === 1) {
    const orig = (msgs[msgs.length - 1] as { from: string; text: string }).text;
    let lo = 1;
    let hi = Math.min(MIN_PREVIEW, orig.length);
    const at = (n: number): void => {
      list = [{ from: (list[0] as { from: string }).from, text: shorten(orig, n) }];
    };
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      at(mid);
      if (size(body()) <= limit) lo = mid;
      else hi = mid - 1;
    }
    at(lo);
  }
  return body();
}
