import type { ChatRoom } from "./chatroom";
import type { RefStore } from "./refstore";
import type { JobMessage } from "./types";

/** What a summary job sends to the model. */
export interface AiInput {
  messages: { role: "system" | "user"; content: string }[];
  max_tokens: number;
}

export interface Env {
  MEM: R2Bucket;
  REFS: DurableObjectNamespace<RefStore>;
  CHATS: DurableObjectNamespace<ChatRoom>;
  JOBS: { sendBatch(messages: MessageSendRequest<JobMessage>[]): Promise<unknown> };
  // The `Ai` binding. Model names come from SUMMARY_MODELS, so they are plain strings.
  AI: { run(model: string, input: AiInput): Promise<unknown> };

  TURN_TIMEOUT_SECONDS?: string;
  MAX_ATTEMPTS?: string;
  WEBHOOK_RETRY_SECONDS?: string;
  WEBHOOK_BODY_CHARS?: string;
  SUMMARY_MODELS: string;
  SUMMARY_MAX_TOKENS: string;

  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_BOT_TOKEN: string;
  SUSWA_TOKEN: string;
  GROK_WEBHOOK_URL: string;
  GROK_WEBHOOK_KEY: string;
}
