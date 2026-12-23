// The chat page. The service keeps the chat; this shows it and sends messages.
//
// A message stays in the outbox (localStorage) until the service has said that it
// is on disk. It carries a key, so sending it again after a lost answer doesn't
// add it twice.
//
// While the model works, the service has its reasoning and the text so far, and
// the page asks for them a few times a second.
//
// An image goes to the service when it is added, and the message only names it,
// in a line "[image <name>]" at its end.
"use strict";

// What the service sends (CONTRACT-4L.md).
interface Message { messageId: number; text: string; date: number }
interface Turn { turnId: string; closedAt: number; messages: Message[]; reasoning: string | null; reply: string | null }
interface OpenTurn { size: number; elapsed: number; attempts: number; reasoning: string; text: string }
interface Chat { turns: Turn[]; waiting: Message[]; turn: OpenTurn | null; problem: string | null }

// What the model was given for a turn: its last request, which repeats the ones before.
type Block =
  | { type: "text"; text: string }
  | { type: "call"; tool: string; input: string }
  | { type: "result"; text: string; error: boolean }
  | { type: "image"; kind: string }
  | { type: "opaque"; json: unknown };
interface Prompt {
  at: number; model: string; system: string;
  tools: { name: string; description: string; schema: unknown }[];
  messages: { role: "user" | "assistant"; blocks: Block[] }[];
  images: string[];
}

interface Outgoing { key: string; text: string; sent?: boolean; error?: string }
// An image of the message being written, with no name until the service has it.
interface Shot { name: string }
// The nodes and text of the open turn, as last shown.
interface Writing { thoughts: HTMLDetailsElement; reply: HTMLDivElement | null; reasoning: string; text: string }

// ---- Checking what comes from outside ----

type Check<T> = (v: unknown) => v is T;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isUnknown = (_v: unknown): _v is unknown => true;
const isString = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number";
const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const literal = <T extends string>(expected: T): Check<T> => (v): v is T => v === expected;
const nullOr = <T>(check: Check<T>): Check<T | null> => (v): v is T | null => v === null || check(v);
const arrayOf = <T>(check: Check<T>): Check<T[]> => (v): v is T[] => Array.isArray(v) && v.every((x) => check(x));
// An object with at least these fields. The compiler holds the checks to the fields of `T`.
function shape<T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v): v is T => {
    if (!isRecord(v)) return false;
    for (const k in fields) if (!fields[k](v[k])) return false;
    return true;
  };
}

const isMessage = shape<Message>({ messageId: isNumber, text: isString, date: isNumber });
const isTurn = shape<Turn>({ turnId: isString, closedAt: isNumber, messages: arrayOf(isMessage), reasoning: nullOr(isString), reply: nullOr(isString) });
const isOpenTurn = shape<OpenTurn>({ size: isNumber, elapsed: isNumber, attempts: isNumber, reasoning: isString, text: isString });
const isChat = shape<Chat>({ turns: arrayOf(isTurn), waiting: arrayOf(isMessage), turn: nullOr(isOpenTurn), problem: nullOr(isString) });

const isTextBlock = shape<Extract<Block, { type: "text" }>>({ type: literal("text"), text: isString });
const isCall = shape<Extract<Block, { type: "call" }>>({ type: literal("call"), tool: isString, input: isString });
const isResult = shape<Extract<Block, { type: "result" }>>({ type: literal("result"), text: isString, error: isBoolean });
const isImage = shape<Extract<Block, { type: "image" }>>({ type: literal("image"), kind: isString });
const isOpaque = shape<Extract<Block, { type: "opaque" }>>({ type: literal("opaque"), json: isUnknown });
const isBlock = (v: unknown): v is Block => isTextBlock(v) || isCall(v) || isResult(v) || isImage(v) || isOpaque(v);
const isRole = (v: unknown): v is "user" | "assistant" => v === "user" || v === "assistant";
const isPrompt = shape<Prompt>({
  at: isNumber, model: isString, system: isString,
  tools: arrayOf(shape<Prompt["tools"][number]>({ name: isString, description: isString, schema: isUnknown })),
  messages: arrayOf(shape<Prompt["messages"][number]>({ role: isRole, blocks: arrayOf(isBlock) })),
  images: arrayOf(isString),
});
const isAddedImage = shape<{ image: string }>({ image: isString });
const isOutgoing = (v: unknown): v is Outgoing =>
  isRecord(v) && isString(v.key) && isString(v.text) && (v.sent === undefined || isBoolean(v.sent)) && (v.error === undefined || isString(v.error));

class ServiceError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

// Where this script came from: "/v/<version>/", or "/" from a service without versions.
// Requests go to the same version, so this page keeps working when a newer one is loaded.
const BASE = document.currentScript instanceof HTMLScriptElement ? new URL(".", document.currentScript.src).pathname : "/";
const CHAT = BASE + "chats/1"; // one chat, one memory
function $(id: string): HTMLElement;
function $<T extends HTMLElement>(id: string, type: new () => T): T;
function $(id: string, type: new () => HTMLElement = HTMLElement): HTMLElement {
  const e = document.getElementById(id);
  if (!(e instanceof type)) throw new Error("the page has no element " + id);
  return e;
}
const scroller = $("scroll"), input = $("text", HTMLTextAreaElement);

const store = {
  get<T>(k: string, check: Check<T>, otherwise: T): T {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(k) ?? "null");
      return check(v) ? v : otherwise;
    } catch { return otherwise; }
  },
  set(k: string, v: unknown): void { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: only this page keeps it */ } },
};

let turns: Turn[] = []; // closed turns shown so far, oldest first
let live: Omit<Chat, "turns"> = { waiting: [], turn: null, problem: null };
let liveAt = 0;        // when `live` was fetched, for the elapsed time
let loaded = false, online = true, refused = "";
let outbox = store.get("suswa.outbox", arrayOf(isOutgoing), []);
let retrying = false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function icon(path: string): SVGElement {
  const make = (tag: "svg" | "path", set: Readonly<Record<string, string | number>>): SVGElement => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(set)) e.setAttribute(k, String(v));
    return e;
  };
  const s = make("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" });
  s.append(make("path", { d: path, fill: "none", stroke: "currentColor", "stroke-width": 1.3, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return s;
}

function picture(name: string, alt: string): HTMLImageElement {
  const i = el("img");
  i.src = BASE + "images/" + name; i.alt = alt;
  return i;
}

// A message's words, and the images named in its last lines.
function readMessage(text: string): { words: string; images: string[] } {
  const lines = text.split("\n"), images: string[] = [];
  for (let name: string | undefined; (name = /^\[image ([0-9a-f]{64}\.(?:png|jpg))\]$/.exec(lines.at(-1) ?? "")?.[1]); lines.pop()) images.unshift(name);
  return { words: lines.join("\n"), images };
}
const writeMessage = (words: string, images: readonly string[]): string => [words, ...images.map((n) => "[image " + n + "]")].filter(Boolean).join("\n");

// ---- Talking to the service ----

// `check` says what the answer to this path has to look like.
async function call<T>(path: string, check: Check<T>, body?: Blob | object): Promise<T> {
  const file = body instanceof Blob;
  const init: RequestInit = {
    method: body ? "POST" : "GET",
    signal: AbortSignal.timeout(file ? 60000 : 20000),
    redirect: "error",
  };
  if (body) {
    init.headers = { "Content-Type": file ? body.type : "application/json" };
    init.body = file ? body : JSON.stringify(body);
  }
  const r = await fetch(path, init);
  let data: unknown = {};
  try { data = await r.json(); } catch { /* not from the service */ }
  if (!r.ok) throw new ServiceError(isRecord(data) && isString(data.error) ? data.error : "status " + r.status, r.status);
  if (!check(data)) throw new ServiceError("the service's answer wasn't understood", r.status);
  return data;
}

function saveOutbox(): void { store.set("suswa.outbox", outbox.filter((m) => !m.sent)); }

let sending = false;
async function flush(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    for (let m: Outgoing | undefined; (m = outbox.find((x) => !x.sent && !x.error)); ) {
      try {
        await call(CHAT + "/messages", isUnknown, { text: m.text, key: m.key });
        m.sent = true;
      } catch (e) {
        if (e instanceof ServiceError && (e.status === 400 || e.status === 413 || e.status === 415)) m.error = e.message;
        else throw e; // no answer, or the service is in trouble: the next round sends it again
      }
      saveOutbox();
    }
  } finally { sending = false; }
}

async function fetchChat(): Promise<Turn[]> {
  const delivered = outbox.filter((m) => m.sent);
  const last = turns.at(-1)?.turnId;
  const c = await call(CHAT + (last ? "/after/" + encodeURIComponent(last) : ""), isChat);
  // More new turns than one answer holds: start over, so there is no gap.
  if (last && c.turns.length >= 50) { turns = []; $("turns").replaceChildren(); return fetchChat(); }
  live = c; liveAt = performance.now(); loaded = true;
  outbox = outbox.filter((m) => !delivered.includes(m)); // the answer has them now
  return c.turns.filter((t) => !turns.some((x) => x.turnId === t.turnId));
}

let timer = 0, running = false, again = false;
async function round(): Promise<void> {
  clearTimeout(timer);
  if (running) { again = true; return; }
  running = true;
  let fresh: Turn[] = [];
  try {
    await flush();
    fresh = await fetchChat();
    online = true; refused = "";
  } catch (e) {
    if (e instanceof ServiceError && e.status === 403) refused = e.message; else online = false;
  }
  running = false;
  show(fresh);
  if (again) { again = false; return round(); }
  if (!document.hidden) timer = setTimeout(round, !online || outbox.length ? 1000 : live.turn ? 400 : 5000);
}

// ---- Showing the chat ----

const dayOf = (ms: number): string => new Date(ms).toDateString();
function dayText(ms: number): string {
  const now = Date.now();
  if (dayOf(ms) === dayOf(now)) return "Today";
  if (dayOf(ms) === dayOf(now - 86400000)) return "Yesterday";
  const d = new Date(ms), sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}
const timeText = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function mine(text: string, ms?: number): HTMLDivElement {
  const { words, images } = readMessage(text);
  const e = el("div", words ? "mine" : "mine bare");
  if (images.length) {
    const row = el("div", "pics");
    for (const name of images) {
      const a = el("a");
      a.href = BASE + "images/" + name;
      a.target = "_blank"; a.rel = "noopener";
      a.append(picture(name, "Image you sent"));
      row.append(a);
    }
    e.append(row);
  }
  if (words) e.append(el("div", "words", words));
  if (ms) e.title = timeText(ms);
  return e;
}

function replyNode(text: string): HTMLDivElement {
  const r = el("div", "reply");
  try { suswaRender.into(r, text); } catch { r.textContent = text; }
  return r;
}

// The model's reasoning, closed until asked for. It is shown as plain text: it
// is notes, not an answer.
function reasoningNode(text: string, open: boolean): HTMLDetailsElement {
  const d = el("details", "reasoning");
  d.open = open;
  const button = el("summary");
  button.title = "Reasoning";
  button.setAttribute("aria-label", "Reasoning");
  button.append(icon("M6 11.5c0-1.4-2-2.3-2-4.8a4 4 0 0 1 8 0c0 2.5-2 3.4-2 4.8zM6.5 14h3"));
  // Whoever opens it wants to read it, so the page stays there.
  button.addEventListener("click", () => { if (!d.open) { following = false; setTimeout(() => d.scrollIntoView({ block: "nearest" })); } });
  d.append(button, el("div", "thoughts", text));
  return d;
}

// ---- What the model was given ----

// The first message is the memory, one block for each entry, and an entry's first
// line says what it is. Only that line counts: the text below it can say anything.
function sortPrompt(p: Prompt, asked: readonly Message[]): [name: string, items: string[]][] {
  const memory: string[] = [], lines: string[] = [], past: string[] = [], now: string[] = [];
  const first = (p.messages[0]?.blocks ?? []).flatMap((b) => b.type === "text" ? [b.text] : []);
  // This turn's messages, found from the end, since the same words may have been sent before.
  const mineNow = new Set<number>();
  for (const m of [...asked].reverse())
    for (let i = first.length - 1; i >= 0; i--)
      if (!mineNow.has(i) && first[i]!.startsWith("[user]\n") && first[i]!.endsWith("\n" + m.text + "\n")) { mineNow.add(i); break; }
  first.forEach((text, i) => {
    if (mineNow.has(i)) now.push(text);
    // How to read the memory, then what stands for older messages, and the notes.
    else if (i === 0 || /^\[((summary|node|leaf|report|tombstone) |assistant\]\nnote: )/.test(text)) memory.push(text);
    // Its lines, `<id>|<text>`, as one list.
    else if (/^[0-9a-f]{12}\|/.test(text)) lines.push(text);
    else if (/^\[(user|assistant|system|tool)\]\n/.test(text)) past.push(text);
    else now.push(text); // the end of the memory, and what a retry is told
  });
  const steps = p.messages.slice(1).flatMap((m) => m.blocks.map((b): string => {
    switch (b.type) {
      case "text": return b.text;
      case "call": return b.tool + " " + b.input;
      case "result": return (b.error ? "Error: " : "Result: ") + b.text;
      case "image": return "(picture)";
      case "opaque": {
        const j = isRecord(b.json) ? b.json : {};
        const said = j.thinking ?? j.text;
        return typeof said === "string" ? "Reasoning: " + said : JSON.stringify(b.json);
      }
    }
  }));
  return [
    ["System prompt", [p.system]],
    ["Tools", p.tools.map((t) => t.name + "\n" + t.description + "\n" + JSON.stringify(t.schema))],
    ["Memory", lines.length ? [...memory, lines.join("")] : memory],
    ["Previous messages", past],
    ["This message", now],
    ["Tool calls and results", steps],
  ];
}

const contextBox = $("context", HTMLDialogElement), contextBody = $("context-body");
let asking = 0; // the newest request, so that a late answer to another one isn't shown
async function showContext(t: Turn): Promise<void> {
  const mine = ++asking;
  contextBody.replaceChildren(el("p", "quiet", "Loading"));
  contextBox.showModal();
  let nodes: HTMLElement[];
  try {
    const p = await call(CHAT + "/prompts/" + encodeURIComponent(t.turnId), isPrompt);
    nodes = [el("p", "quiet", p.model + ", " + dayText(p.at) + " " + timeText(p.at))];
    for (const [name, items] of sortPrompt(p, t.messages)) {
      if (!items.length) continue;
      const d = el("details"), s = el("summary", "", name);
      s.append(el("span", "quiet", items.reduce((n, x) => n + x.length, 0).toLocaleString() + " characters"));
      d.append(s, ...items.map((x) => el("div", "part", x.trimEnd())));
      nodes.push(d);
    }
    if (p.images.length) {
      const d = el("details"), s = el("summary", "", "Pictures"), row = el("div", "part pics");
      s.append(el("span", "quiet", String(p.images.length)));
      row.append(...p.images.map((n) => picture(n, "Picture the model was given")));
      d.append(s, row);
      nodes.push(d);
    }
  } catch (e) {
    const old = e instanceof ServiceError && e.status === 404;
    nodes = [el("p", "quiet", old ? "This wasn't recorded for this answer." : "The service can't be reached. Close this and try again.")];
  }
  if (mine === asking) contextBody.replaceChildren(...nodes);
}
$("context-close").addEventListener("click", () => contextBox.close());
contextBox.addEventListener("click", (e) => { if (e.target === contextBox) contextBox.close(); }); // beside the box

function contextButton(t: Turn): HTMLButtonElement {
  const b = el("button", "given");
  b.type = "button"; b.title = "What the model was given";
  b.setAttribute("aria-label", b.title);
  b.append(icon("M8 2.5l5.5 3L8 8.5l-5.5-3zM2.5 8.5l5.5 3 5.5-3M2.5 11.2l5.5 3 5.5-3"));
  b.addEventListener("click", () => { void showContext(t); });
  return b;
}

// What the model has written in the open turn. The text may still be dropped:
// it is the answer only once the turn has closed. Returns whether that changed.
let writing: Writing | null = null;
const wide = new Set<string>(); // turns whose reasoning was open when they closed
function showWriting(): boolean {
  const t = live.turn;
  if (!t || !(t.reasoning || t.text)) {
    const had = writing !== null;
    writing = null;
    if (had) $("live").replaceChildren();
    return had;
  }
  const reasoning = t.reasoning ?? "", text = t.text ?? "";
  const changed = !writing || reasoning !== writing.reasoning || text !== writing.text;
  if (!writing) {
    writing = { thoughts: reasoningNode("", false), reply: null, reasoning: "", text: "" };
    writing.thoughts.hidden = true;
    $("live").replaceChildren(writing.thoughts);
  }
  if (reasoning !== writing.reasoning) {
    const box = writing.thoughts.querySelector<HTMLElement>(".thoughts")!; // reasoningNode made it
    const end = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    writing.thoughts.hidden = !reasoning;
    box.textContent = writing.reasoning = reasoning;
    if (end) box.scrollTop = box.scrollHeight;
  }
  if (text !== writing.text) {
    writing.text = text;
    const next = text ? replyNode(text) : null;
    writing.reply?.remove();
    if (next) $("live").append(next);
    writing.reply = next;
  }
  return changed;
}

function turnNode(t: Turn): HTMLElement {
  const box = el("section", "turn");
  const start = (t.messages[0]?.date ?? t.closedAt / 1000) * 1000;
  const before = turns.at(-1);
  if (!before || dayOf(before.closedAt) !== dayOf(start)) box.append(el("p", "day", dayText(start)));
  for (const m of t.messages) box.append(mine(m.text, m.date * 1000));
  box.append(contextButton(t));
  if (t.reasoning) box.append(reasoningNode(t.reasoning, wide.has(t.turnId)));
  if (t.reply) box.append(replyNode(t.reply));
  else box.append(el("p", "none", "This turn ended without a reply."));
  return box;
}

function workText(turn: OpenTurn): string {
  const s = Math.round((turn.elapsed + performance.now() - liveAt) / 1000);
  const t = s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s";
  return (turn.text ? "Writing, " : turn.reasoning ? "Thinking, " : "Working, ") + t + (turn.attempts > 1 ? ". Try " + turn.attempts + " of 3" : "");
}

// Whether to follow what comes in. The reader's scrolling decides: away from the
// end stops it, back to the end starts it again.
let following = true;
scroller.addEventListener("scroll", () => {
  following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
}, { passive: true });

let shownNow = "", shownState = "";
function show(fresh: readonly Turn[]): void {
  let changed = fresh.length > 0;
  const first = turns.length === 0;
  let newest: HTMLElement | null = null;
  // The turn that was being written has closed: its reasoning stays as it was.
  if (fresh[0] && writing?.thoughts.open) wide.add(fresh[0].turnId);
  for (const t of fresh) { newest = turnNode(t); $("turns").append(newest); turns.push(t); }

  // Messages without an answer: the ones the service has, then the outbox.
  const answered = new Set(turns.slice(-60).flatMap((t) => t.messages.map((m) => m.messageId)));
  const waiting = live.waiting.filter((m) => !answered.has(m.messageId));
  const size = live.turn ? live.turn.size : waiting.length;
  const now = JSON.stringify([waiting.map((m) => m.messageId), size, outbox, online]);
  if (now !== shownNow) {
    shownNow = now; changed = true;
    const node = (m: Message) => mine(m.text, m.date * 1000);
    const nodes: HTMLElement[] = waiting.slice(size).flatMap((m) => [node(m), el("p", "under", "Queued for the next turn")]);
    for (const m of outbox) {
      nodes.push(mine(m.text));
      if (m.error) {
        const p = el("p", "under bad", "Not sent: " + m.error + ". ");
        const b = el("button", "text", "Edit");
        b.type = "button";
        b.onclick = () => { outbox = outbox.filter((x) => x !== m); saveOutbox(); takeBack(m.text); input.focus(); show([]); };
        p.append(b); nodes.push(p);
      } else if (!online && !m.sent) nodes.push(el("p", "under", "Not confirmed yet. Trying again"));
    }
    $("now").replaceChildren(...waiting.slice(0, size).map(node)); // the answer comes below these
    $("next").replaceChildren(...nodes);
  }

  if (showWriting()) changed = true;

  const state = live.turn ? "work" : live.problem && waiting.length ? "problem " + live.problem + retrying : "";
  if (state !== shownState) {
    shownState = state; changed = true;
    if (live.turn) {
      const w = el("div", "work", workText(live.turn));
      w.setAttribute("aria-live", "off"); // or a screen reader reads out every second
      $("state").replaceChildren(w);
    }
    else if (state) $("state").replaceChildren(problemNode());
    else $("state").replaceChildren();
  }
  tick();

  $("link").textContent = refused ? "The service refused this device: " + refused : online ? "" : "Not connected";
  $("empty").hidden = !loaded || turns.length + waiting.length + outbox.length > 0;

  if (first && newest) scroller.scrollTop = scroller.scrollHeight;
  else if (following && changed) {
    // Go to the end, but not past the start of the answer that is coming in: a
    // long one is read from its beginning. Never back up.
    const answer = writing?.reply ?? newest?.querySelector(".reply");
    const start = answer ? scroller.scrollTop + answer.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 60 : Infinity;
    scroller.scrollTop = Math.max(scroller.scrollTop, Math.min(scroller.scrollHeight, start));
  }
}

function problemNode(): HTMLDivElement {
  const box = el("div", "problem");
  box.append(el("p", "", "No answer after three tries. Your message is kept."));
  const d = el("details");
  d.append(el("summary", "", "What went wrong"), el("p", "", live.problem ?? ""));
  const b = el("button", "", "Try again");
  b.type = "button";
  b.onclick = async () => {
    if (retrying) return;
    retrying = true;
    try { await call(CHAT + "/retry", isUnknown, {}); } catch { online = false; }
    retrying = false;
    round();
  };
  box.append(d, b);
  return box;
}

function tick(): void {
  const w = document.querySelector("#state .work");
  if (!w || !live.turn || !online) return;
  const text = workText(live.turn);
  if (w.textContent !== text) w.textContent = text;
}
setInterval(tick, 1000);

// ---- Writing ----

function draft(): void {
  store.set("suswa.draft", input.value);
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}

// The images of the message being written: {name}, with no name until the
// service has it. The model gets the newest 8 of the chat, so no message has more.
const MOST = 8, EDGE = 1540;
let shots: Shot[] = store.get("suswa.shots", arrayOf(isString), []).map((name) => ({ name }));
let sendAfter = false; // send was pressed while an image was on its way
const note = (t: string): void => { $("note").textContent = t; };

function showShots(): void {
  store.set("suswa.shots", shots.filter((s) => s.name).map((s) => s.name));
  $("shots").hidden = !shots.length;
  $("shots").replaceChildren(...shots.map((s) => {
    const box = el("div", s.name ? "shot" : "shot busy");
    if (s.name) box.append(picture(s.name, "Added image"));
    const b = el("button");
    b.type = "button"; b.title = "Remove image";
    b.setAttribute("aria-label", "Remove image");
    b.append(icon("M5 5l6 6M11 5l-6 6"));
    b.onclick = () => { shots = shots.filter((x) => x !== s); showShots(); input.focus(); };
    box.append(b);
    return box;
  }));
}

// Any image the browser can read, as a PNG or JPEG no larger than the model looks
// at. Drawing it anew also drops what a photo says about where it was taken.
async function redraw(file: File): Promise<Blob> {
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); } catch { throw new ServiceError("this browser can't read it as an image", 0); }
  const scale = Math.min(1, EDGE / Math.max(image.width, image.height));
  const c = el("canvas");
  c.width = Math.max(1, Math.round(image.width * scale)); c.height = Math.max(1, Math.round(image.height * scale));
  const pen = c.getContext("2d");
  if (!pen) throw new ServiceError("this browser can't draw it", 0);
  pen.imageSmoothingQuality = "high";
  pen.drawImage(image, 0, 0, c.width, c.height);
  const as = (type: string) => new Promise<Blob>((done, failed) =>
    c.toBlob((blob) => blob ? done(blob) : failed(new ServiceError("this browser can't convert it", 0)), type, 0.9));
  if (file.type !== "image/jpeg") {
    const png = await as("image/png");
    if (png.size < 1500000) return png;
  }
  pen.globalCompositeOperation = "destination-over"; // JPEG has no transparency
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, c.width, c.height);
  return as("image/jpeg");
}

async function addImages(files: readonly File[]): Promise<void> {
  const images = files.filter((f) => f.type.startsWith("image/"));
  note(images.length < files.length ? "Only images can be added." : "");
  if (shots.length + images.length > MOST) note("A message can have up to " + MOST + " images.");
  await Promise.all(images.slice(0, MOST - shots.length).map(async (file) => {
    const s = { name: "" };
    shots.push(s); showShots();
    try { s.name = (await call(BASE + "images", isAddedImage, await redraw(file))).image; }
    catch (e) {
      shots = shots.filter((x) => x !== s);
      sendAfter = false;
      note("Image not added: " + (e instanceof ServiceError ? e.message : "the service can't be reached") + ".");
    }
    showShots();
  }));
  if (sendAfter && shots.every((s) => s.name)) send();
}

// A message that was not sent goes back to be edited.
function takeBack(text: string): void {
  const { words, images } = readMessage(text);
  input.value = [words, input.value].filter(Boolean).join("\n");
  shots = [...images.map((name) => ({ name })), ...shots];
  showShots(); draft();
}

function send(): void {
  sendAfter = shots.some((s) => !s.name);
  if (sendAfter) return;
  const text = writeMessage(input.value.trim(), shots.map((s) => s.name));
  if (!text) { input.focus(); return; }
  outbox.push({ key: crypto.randomUUID(), text });
  saveOutbox();
  input.value = ""; shots = [];
  note(""); showShots(); draft();
  show([]);
  scroller.scrollTop = scroller.scrollHeight;
  following = true;
  round();
}

$("compose").addEventListener("submit", (e) => { e.preventDefault(); send(); });
input.addEventListener("input", draft);
input.addEventListener("keydown", (e) => {
  // On a touch keyboard Return makes a new line, and the button sends.
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); send(); }
});
document.addEventListener("paste", (e) => {
  if (!e.clipboardData) return;
  const files = [...e.clipboardData.files];
  // Office programs put a picture of copied text next to the text: the text is meant.
  if (!files.length || e.clipboardData.types.includes("text/plain")) return;
  e.preventDefault();
  addImages(files);
  input.focus();
});
// Files can be dropped anywhere: the browser would leave the page to open one.
const dropping = (on: boolean) => document.body.classList.toggle("drop", on);
addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  dropping(true);
});
addEventListener("dragleave", (e) => { if (!e.relatedTarget) dropping(false); });
addEventListener("drop", (e) => {
  dropping(false);
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  addImages([...e.dataTransfer.files]);
  input.focus();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) round(); });
addEventListener("online", () => round());

input.value = store.get("suswa.draft", isString, "");
showShots();
draft();
if (!matchMedia("(pointer: coarse)").matches) input.focus();
round();
