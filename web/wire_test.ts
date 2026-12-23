// Runs the page's own checks on answers that the service gave, so that the two
// can't disagree about their shape. `bazel test //:local_wire_test` runs it:
//
//   node wire_test.js app.js (<check> <answer file>)...

// The little of Node that this needs.
declare function require(name: "node:fs"): { readFileSync(path: string, encoding: "utf8"): string };
declare function require(name: "node:vm"): {
  createContext(): object;
  runInContext(code: string, context: object): unknown;
};
declare const process: { argv: string[] };

(() => {
  const { readFileSync } = require("node:fs");
  const { createContext, runInContext } = require("node:vm");

  const [app, ...pairs] = process.argv.slice(2);
  if (app === undefined || pairs.length === 0 || pairs.length % 2 !== 0) throw new Error("usage: app.js (<check> <file>)...");

  // The checks are declared at the top of the page's script. What follows them
  // needs a page, so the script stops there, with the checks already defined.
  const page = createContext();
  let stopped: unknown;
  try {
    runInContext(readFileSync(app, "utf8"), page);
  } catch (e) {
    stopped = e;
  }

  for (let i = 0; i < pairs.length; i += 2) {
    const check = pairs[i] ?? "", file = pairs[i + 1] ?? "";
    if (!/^is[A-Za-z]+$/.test(check)) throw new Error("not a check: " + check);
    if (runInContext("typeof " + check, page) !== "function") throw new Error("the page has no " + check + "; it stopped with " + String(stopped));
    const answer = readFileSync(file, "utf8");
    if (runInContext(check + "(JSON.parse(" + JSON.stringify(answer) + "))", page) !== true) {
      throw new Error("the page refuses this answer (" + check + "): " + answer.slice(0, 2000));
    }
  }
})();
