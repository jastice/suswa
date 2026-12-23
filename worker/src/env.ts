import type { ChatRoom } from "./chatroom";
import type { RefStore } from "./refstore";
import type { JobMessage } from "./types";

export interface Env {
  MEM: R2Bucket;
  REFS: DurableObjectNamespace<RefStore>;
  CHATS: DurableObjectNamespace<ChatRoom>;
  JOBS: Queue<JobMessage>;
  AI: Ai;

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
