// Shows the panel for each element of the page, from `<id>/given`, and holds back
// the page's load event (with the picture `held`) until all have their answer.
// `suswa.web.panelTest` serves this, runs it in headless Chrome and checks what the page has then.
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isFunction = (v: unknown): v is (...args: unknown[]) => unknown => typeof v === "function";

const path: string = "./panel.js";
const script: unknown = await import(path);
const load = isRecord(script) ? script.loadUnisonModule : null;
const loaded: unknown = isFunction(load) ? await load(fetch("panel.wasm")) : null;
const given = isRecord(loaded) && isRecord(loaded.exports) ? loaded.exports.given : null;
if (!isFunction(given)) throw new Error("no panel");
for (const element of document.querySelectorAll("div[id]")) {
  given({ element, images: "images/", address: element.id + "/given" });
  for (let i = 0; i < 200 && (element.textContent ?? "").trim() === "Loading"; i++) await new Promise((done) => setTimeout(done, 25));
}
await fetch("ready");

export {};
