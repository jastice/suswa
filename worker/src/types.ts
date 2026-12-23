/** `InMessage` of the contract. */
export interface InMessage {
  /** Assigned by the chat's Durable Object; grows with every message. */
  updateId: number;
  from: string;
  date: number;
  text: string;
}

/** A message as an interface posts it. The same `key` again changes nothing. */
export interface NewMessage {
  from: string;
  text: string;
  key?: string;
}

/** A reply as an interface reads it back. `seq` grows with every reply. */
export interface Reply {
  seq: number;
  turnId: string;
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

/** Job record stored in R2 at `jobs/<key>`. */
export type JobRecord =
  | { status: "pending"; queuedAt: number; model: string; system: string; prompt: string }
  | { status: "done"; text: string; model: string; finishedAt: number }
  | { status: "failed"; error: string; finishedAt: number };
