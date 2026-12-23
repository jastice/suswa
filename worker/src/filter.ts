import type { Env } from "./env";
import type { NewMessage } from "./types";

/**
 * Content filter hook. Called for every message before it reaches the chat's
 * Durable Object. Returning false drops the message silently (the sender still
 * gets 200).
 *
 * TODO: the existing sensitive-content classifier goes here. Until then every
 * message is allowed.
 */
export async function allowMessage(_env: Env, _message: NewMessage): Promise<boolean> {
  return true;
}
