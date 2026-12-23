/** `InMessage` of the contract. */
export interface InMessage {
  updateId: number;
  messageId: number;
  from: string;
  date: number;
  text: string;
}

/** `JobSpec` of the contract. */
export interface JobSpec {
  key: string;
  compactor: string;
  model: string;
  system: string;
  prompt: string;
}

/** Queue message: the job key; the spec lives in R2 under `jobs/<key>`. */
export interface JobMessage {
  key: string;
}

export interface TelegramUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number };
  date: number;
  text?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  [k: string]: unknown;
}

/** Job record stored in R2 at `jobs/<key>`. */
export type JobRecord =
  | { status: "pending"; queuedAt: number; model: string; system: string; prompt: string }
  | { status: "done"; text: string; model: string; finishedAt: number }
  | { status: "failed"; error: string; finishedAt: number };
