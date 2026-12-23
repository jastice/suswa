import type { Env } from "./env";
import type { TelegramUpdate } from "./types";

/**
 * Content filter hook. Called for every Telegram update that carries a text
 * message, before it reaches the chat's Durable Object. Returning false drops
 * the message silently (Telegram still gets 200).
 *
 * TODO: the existing sensitive-content classifier goes here. Until then every
 * message is allowed.
 */
export async function allowMessage(_env: Env, _update: TelegramUpdate): Promise<boolean> {
  return true;
}
