// Shows a reply: Markdown, with HTML excerpts from the knowledge bases in it.
//
// Two steps. `toHtml` turns the Markdown into an HTML string and leaves the HTML
// it finds as it is. That string is not trusted. `clean` parses it into an inert
// document and builds new nodes from it, copying only the elements and attributes
// listed here. Everything shown goes through `clean`.
"use strict";

// The page loads the compiled files as classic scripts, so this is a global.
const suswaRender = (() => {
  interface Link { text: string; href: string; next: number }
  // A run of *, _ or ~ that may open or close emphasis.
  interface Run { c: "*" | "_" | "~"; n: number; open: boolean; close: boolean; pre: string; post: string }
  // What `clean` accepts for an attribute: the elements that may have it (null:
  // any), and the values.
  type Rule = readonly [on: ReadonlySet<string> | null, ok: RegExp];
  const set = (s: string): Set<string> => new Set(s.split(" "));

  // Copied. Anything not in one of these lists is replaced by its children.
  const KEEP = set("p br hr h1 h2 h3 h4 h5 h6 strong b em i u s del ins mark small sub sup code pre kbd samp var q cite " +
    "abbr dfn time blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col figure figcaption " +
    "details summary div span section article aside header footer main ruby rt rp bdi bdo wbr a");
  const MATH = set("math mrow mi mn mo ms mtext mspace msup msub msubsup mfrac msqrt mroot mover munder munderover " +
    "mtable mtr mtd mstyle mpadded mphantom mmultiscripts mprescripts semantics");
  // Dropped with everything in them.
  const DROP = set("script style template noscript iframe frame frameset noframes object embed applet svg link meta base " +
    "head title input button select textarea option datalist video audio source track canvas map area dialog annotation " +
    "annotation-xml");
  // Replaced by their children, or, for img, by the alternative text.
  const UNWRAP = set("img picture font center big tt strike nav form fieldset legend label html body address hgroup data " +
    "output meter progress search menu");
  const MATH_NS = "http://www.w3.org/1998/Math/MathML";
  const known = (name: string): boolean => KEEP.has(name) || DROP.has(name) || UNWRAP.has(name) || MATH.has(name);

  // ---- Markdown to HTML -------------------------------------------------

  const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ENTITIES[c] ?? c);
  const TAG = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/y;
  const COMMENT = /<!--[\s\S]*?-->/y;
  const ENTITY = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;
  const URL_AT = /https?:\/\/[^\s<>"`]+/y;
  const at = (re: RegExp, s: string, i: number): RegExpExecArray | null => { re.lastIndex = i; return re.exec(s); };

  // [text](target "title") starting at i. `ends` is the position of the `]` for each `[`.
  function linkAt(s: string, i: number, ends: ReadonlyMap<number, number>): Link | null {
    const end = ends.get(i);
    if (end === undefined || s[end + 1] !== "(") return null;
    const m = at(/\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/y, s, end + 1);
    return m && { text: s.slice(i + 1, end), href: (m[1] ?? m[2] ?? "").replace(/\\([!-/:-@[-`{-~])/g, "$1"), next: end + 1 + m[0].length };
  }

  function bracketEnds(s: string): Map<number, number> {
    const ends = new Map<number, number>(), open: number[] = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "[") open.push(i);
      else if (s[i] === "]") {
        const from = open.pop();
        if (from !== undefined) ends.set(from, i);
      }
    }
    return ends;
  }

  function inline(s: string, depth = 0): string {
    const out: (string | Run)[] = []; // strings of HTML, and delimiter runs {c, n, open, close}
    const ends = bracketEnds(s), noTicks = new Set<number>(), noMath = new Set<string>();
    let text = "";
    const flush = () => { if (text) { out.push(esc(text)); text = ""; } };
    const html = (h: string) => { flush(); out.push(h); };
    let i = 0;
    while (i < s.length) {
      const c = s.charAt(i);
      let link: Link | null, entity: RegExpExecArray | null, url: RegExpExecArray | null;
      if (c === "`") {
        let n = 1;
        while (s[i + n] === "`") n++;
        let end = -1;
        if (!noTicks.has(n)) {
          const re = new RegExp("(?<!`)`{" + n + "}(?!`)", "g");
          re.lastIndex = i + n;
          end = re.exec(s)?.index ?? -1;
          if (end < 0) noTicks.add(n);
        }
        if (end < 0) { text += "`".repeat(n); i += n; continue; }
        let body = s.slice(i + n, end).replace(/\n/g, " ");
        if (/^ .*\S.* $/.test(body)) body = body.slice(1, -1);
        html("<code>" + esc(body) + "</code>");
        i = end + n;
      } else if ((c === "\\" && (s[i + 1] === "(" || s[i + 1] === "[")) || s.startsWith("$$", i)) {
        // Math in TeX is not typeset, but it is kept whole.
        const close = c === "$" ? "$$" : s[i + 1] === "(" ? "\\)" : "\\]";
        const end = noMath.has(close) ? -1 : s.indexOf(close, i + 2);
        if (end < 0) { noMath.add(close); text += c === "$" ? "$$" : s.charAt(i + 1); i += 2; continue; }
        html("<code>" + esc(s.slice(i + 2, end).trim()) + "</code>");
        i = end + 2;
      } else if (c === "\\" && s[i + 1] === "\n") {
        html("<br>"); i += 2;
      } else if (c === "\\" && /[!-/:-@[-`{-~]/.test(s[i + 1] ?? "")) {
        text += s.charAt(i + 1); i += 2;
      } else if (c === "\n") {
        text = text.replace(/ +$/, ""); html("<br>"); i++;
      } else if (c === "!" && s[i + 1] === "[" && (link = linkAt(s, i + 1, ends))) {
        html('<img alt="' + esc(link.text) + '">'); i = link.next;
      } else if (c === "[" && (link = linkAt(s, i, ends))) {
        html('<a href="' + esc(link.href) + '">' + (depth < 8 ? inline(link.text, depth + 1) : esc(link.text)) + "</a>"); i = link.next;
      } else if (c === "<") {
        const auto = at(/<((?:https?:\/\/|mailto:)[^\s<>]*)>/y, s, i), tag = at(TAG, s, i), note = at(COMMENT, s, i);
        if (auto) { const to = esc(auto[1] ?? ""); html('<a href="' + to + '">' + to + "</a>"); i += auto[0].length; }
        else if (note) i += note[0].length;
        // A name that isn't HTML, such as List<Text>, is text.
        else if (tag && known((tag[1] ?? "").toLowerCase())) { html(tag[0]); i += tag[0].length; }
        else { text += c; i++; }
      } else if (c === "&" && (entity = at(ENTITY, s, i))) {
        html(entity[0]); i += entity[0].length;
      } else if (c === "h" && !/\w/.test(s[i - 1] ?? "") && (url = at(URL_AT, s, i))) {
        let u = url[0].replace(/[.,;:!?'*_~\]]+$/, "");
        while (u.endsWith(")") && u.split(")").length > u.split("(").length) u = u.slice(0, -1);
        html('<a href="' + esc(u) + '">' + esc(u) + "</a>"); i += u.length;
      } else if (c === "*" || c === "_" || c === "~") {
        let n = 1;
        while (s[i + n] === c) n++;
        const before = s[i - 1] ?? " ", after = s[i + n] ?? " ";
        const space = /\s/, punct = /[^\w\s\u0080-\uffff]/;
        const left = !space.test(after) && (!punct.test(after) || space.test(before) || punct.test(before));
        const right = !space.test(before) && (!punct.test(before) || space.test(after) || punct.test(after));
        const open = c === "_" ? left && (!right || punct.test(before)) : left;
        const close = c === "_" ? right && (!left || punct.test(after)) : right;
        if (c === "~" && n !== 2) text += c.repeat(n);
        else { flush(); out.push({ c, n, open, close, pre: "", post: "" }); }
        i += n;
      } else { text += c; i++; }
    }
    flush();
    // Pair the runs: a closing run takes the nearest open run of its character.
    const stacks: Record<Run["c"], number[]> = { "*": [], _: [], "~": [] };
    out.forEach((d, k) => {
      if (typeof d === "string") return;
      const mine = stacks[d.c];
      while (d.close && d.n) {
        const top = mine.at(-1), o = top === undefined ? undefined : out[top];
        if (top === undefined || typeof o !== "object") break;
        const n = Math.min(o.n, d.n, 2), tag = d.c === "~" ? "del" : n === 2 ? "strong" : "em";
        for (const st of Object.values(stacks)) while ((st.at(-1) ?? -1) > top) st.pop();
        o.post = "<" + tag + ">" + o.post; d.pre += "</" + tag + ">";
        o.n -= n; d.n -= n;
        if (!o.n) mine.pop();
      }
      if (d.open && d.n) mine.push(k);
    });
    // Leftover delimiters stay as text: outside the tags of an opening run, after those of a closing one.
    return out.map((d) => typeof d === "string" ? d : d.pre + d.c.repeat(d.n) + d.post).join("");
  }

  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
  const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)/;
  const DELIMS = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  const BLOCK_TAGS = set("p h1 h2 h3 h4 h5 h6 pre blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td figure figcaption div " +
    "section article aside header footer main math hr center nav form address style script html body head picture svg iframe");
  const htmlStart = (line: string): string | null => {
    const m = /^ {0,3}<(!--|\/?([a-zA-Z][a-zA-Z0-9]*)(?=[\s>\/]|$))/.exec(line);
    if (!m) return null;
    const name = m[2]?.toLowerCase() ?? "!--";
    return name === "!--" || BLOCK_TAGS.has(name) || name === "details" || name === "summary" ? name : null;
  };
  const indentOf = (line: string): number => line.length - line.replace(/^ +/, "").length;
  const startsBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || /^ {0,3}>/.test(line) ||
    /^ {0,3}(?:[-*+]|1[.)])\s+\S/.test(line) || htmlStart(line) !== null;

  // One past the last line of the HTML element that starts at line i: where its
  // tag closes, blank lines included, or, if it never does, the next blank line.
  function htmlEnd(lines: readonly string[], i: number, name: string): number {
    if (name === "!--") {
      for (let j = i; j < lines.length; j++) if (lines[j]?.includes("-->")) return j + 1;
    } else if (name !== "hr" && name !== "details" && name !== "summary") {
      const re = new RegExp("<(/?)" + name + "(?=[\\s>/])", "gi");
      let depth = 0;
      for (let j = i; j < lines.length; j++) {
        for (const m of (lines[j] ?? "").matchAll(re)) depth += m[1] ? -1 : 1;
        if (depth <= 0) return j + 1;
      }
    }
    let j = i + 1;
    while (lines[j]?.trim()) j++;
    return j;
  }

  function cells(line: string): string[] {
    const row: string[] = [];
    let cell = "";
    let ticks = false;
    const s = line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1");
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && s[i + 1] === "|") { cell += "|"; i++; }
      else if (s[i] === "|" && !ticks) { row.push(cell); cell = ""; }
      else { if (s[i] === "`") ticks = !ticks && s.indexOf("`", i + 1) > 0; cell += s.charAt(i); }
    }
    row.push(cell);
    return row.map((c) => c.trim());
  }

  // `excerpts` collects blocks of HTML. They are parsed on their own later, so a
  // stray closing tag in one can't change what is around it.
  function blocks(lines: readonly string[], excerpts: string[], depth = 0): string {
    const out: string[] = [];
    let i = 0;
    // The line at k, or "" past the end.
    const lineAt = (k: number): string => lines[k] ?? "";
    const para = (ls: readonly string[]): string => "<p>" + inline(ls.map((l) => l.trimStart()).join("\n").trimEnd()) + "</p>";
    if (depth > 12) return lines.some((l) => l.trim()) ? para(lines) : "";
    while (i < lines.length) {
      const line = lineAt(i);
      let m: RegExpExecArray | null, name: string | null;
      if (!line.trim()) { i++; }
      else if ((m = FENCE.exec(line))) {
        const [, fence = "", info = ""] = m;
        const end = new RegExp("^ {0,3}" + fence.charAt(0) + "{" + fence.length + ",}\\s*$"), pad = indentOf(line), body: string[] = [];
        for (i++; i < lines.length && !end.test(lineAt(i)); i++) body.push(lineAt(i).slice(Math.min(pad, indentOf(lineAt(i)))));
        i++;
        const lang = /^[\w+#.-]{1,30}/.exec(info)?.[0];
        out.push("<pre><code" + (lang ? ' data-lang="' + esc(lang) + '"' : "") + ">" + esc(body.join("\n")) + "\n</code></pre>");
      } else if ((m = HEADING.exec(line))) {
        const [, marks = "", title = ""] = m;
        out.push("<h" + marks.length + ">" + inline(title) + "</h" + marks.length + ">"); i++;
      } else if (RULE.test(line)) { out.push("<hr>"); i++; }
      else if (/^ {0,3}>/.test(line)) {
        const body: string[] = [];
        for (; lineAt(i).trim() && (/^ {0,3}>/.test(lineAt(i)) || !startsBlock(lineAt(i))); i++)
          body.push(lineAt(i).replace(/^ {0,3}> ?/, ""));
        out.push("<blockquote>" + blocks(body, excerpts, depth + 1) + "</blockquote>");
      } else if ((m = ITEM.exec(line)) && indentOf(line) < 4) {
        const marker = m[2] ?? "", ordered = /\d/.test(marker), kind = marker.at(-1);
        const items: { n: string; body: [string, ...string[]] }[] = [];
        // The item at line k, if it belongs to this list.
        const itemAt = (k: number): RegExpExecArray | null => {
          const x = ITEM.exec(lineAt(k));
          return x && indentOf(lineAt(k)) < 4 && x[2]?.at(-1) === kind && /\d/.test(x[2] ?? "") === ordered ? x : null;
        };
        let loose = false;
        while (i < lines.length && (m = itemAt(i)) && !RULE.test(lineAt(i))) {
          const [, indent = "", mark = "", space = ""] = m;
          const base = indent.length, width = base + mark.length + (space.length > 4 || !space ? 1 : space.length);
          const body: [string, ...string[]] = [lineAt(i).slice(width)];
          for (i++; i < lines.length; i++) {
            const l = lineAt(i), pad = indentOf(l);
            if (!l.trim()) {
              const next = lines.slice(i + 1).find((x) => x.trim());
              if (next === undefined || indentOf(next) < base + 2) break;
              body.push("");
            } else if (pad >= base + 2) body.push(l.slice(Math.min(pad, width)));
            else if (body.at(-1)?.trim() && !ITEM.test(l) && !startsBlock(l)) body.push(l);
            else break;
          }
          let gap = false;
          while (i < lines.length && !lineAt(i).trim()) { gap = true; i++; }
          if (gap && i < lines.length && itemAt(i)) loose = true;
          items.push({ n: mark, body });
        }
        const li = items.map(({ body }): string => {
          const task = /^\[([ xX])\]\s+/.exec(body[0]);
          if (task) body[0] = body[0].slice(task[0].length);
          let h = blocks(body, excerpts, depth + 1);
          if (!loose) h = h.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
          return "<li>" + (task ? (task[1] === " " ? "☐ " : "☑ ") : "") + h + "</li>";
        }).join("");
        const start = parseInt(items[0]?.n ?? "1", 10);
        out.push(ordered ? "<ol" + (start !== 1 ? ' start="' + start + '"' : "") + ">" + li + "</ol>" : "<ul>" + li + "</ul>");
      } else if (/^ {4}/.test(line)) {
        const body: string[] = [];
        for (; i < lines.length && (/^ {4}/.test(lineAt(i)) || !lineAt(i).trim()); i++) body.push(lineAt(i).slice(4));
        out.push("<pre><code>" + esc(body.join("\n").trimEnd()) + "\n</code></pre>");
      } else if ((name = htmlStart(line))) {
        const from = i;
        i = htmlEnd(lines, i, name);
        if (name === "details" || name === "summary") { out.push(lines.slice(from, i).join("\n")); continue; }
        // HTML blocks that follow each other are one excerpt.
        for (;;) {
          let j = i;
          while (j < lines.length && !lineAt(j).trim()) j++;
          const next = j < lines.length ? htmlStart(lineAt(j)) : null;
          if (!next || next === "details" || next === "summary") break;
          i = htmlEnd(lines, j, next);
        }
        const raw = lines.slice(from, i).join("\n");
        if (/^\s*<\/details>\s*$/i.test(raw)) out.push(raw);
        else out.push('<div data-excerpt="' + (excerpts.push(raw) - 1) + '"></div>');
      } else if (line.includes("|") && i + 1 < lines.length && DELIMS.test(lineAt(i + 1)) && cells(line).length === cells(lineAt(i + 1)).length) {
        const align = cells(lineAt(i + 1)).map((c) => c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : "");
        const row = (cs: readonly string[], t: "th" | "td"): string => "<tr>" + align.map((a, k) => "<" + t + (a ? ' align="' + a + '"' : "") + ">" + inline(cs[k] ?? "") + "</" + t + ">").join("") + "</tr>";
        const head = row(cells(line), "th"), body: string[] = [];
        for (i += 2; lineAt(i).trim() && !startsBlock(lineAt(i)); i++) body.push(row(cells(lineAt(i)), "td"));
        out.push("<table><thead>" + head + "</thead><tbody>" + body.join("") + "</tbody></table>");
      } else {
        const body = [line];
        for (i++; lineAt(i).trim() && !startsBlock(lineAt(i)); i++) {
          if (/^ {0,3}(=+|-+)\s*$/.test(lineAt(i))) break;
          body.push(lineAt(i));
        }
        const under = /^ {0,3}(=+|--+)\s*$/.exec(lineAt(i));
        if (under) { i++; const h = under[1]?.startsWith("=") ? "h1" : "h2"; out.push("<" + h + ">" + inline(body.join("\n").trim()) + "</" + h + ">"); }
        else out.push(para(body));
      }
    }
    return out.join("");
  }

  function toHtml(markdown: string): { html: string; excerpts: string[] } {
    const excerpts: string[] = [];
    const lines = markdown.replace(/\r\n?/g, "\n").replace(/\u0000/g, "\ufffd").split("\n")
      .map((l) => l.replace(/^[ \t]+/, (w) => w.replace(/\t/g, "    ")));
    return { html: blocks(lines, excerpts), excerpts };
  }

  // ---- HTML to safe nodes -----------------------------------------------

  const COUNT = /^[1-9]\d{0,2}$/;
  const ATTRS: Readonly<Record<string, Rule>> = {
    colspan: [set("td th"), COUNT], rowspan: [set("td th"), COUNT], span: [set("col colgroup"), COUNT],
    scope: [set("th"), /^(?:row|col|rowgroup|colgroup)$/], align: [set("td th"), /^(?:left|right|center)$/],
    start: [set("ol"), /^-?\d{1,9}$/], value: [set("li"), /^-?\d{1,9}$/], open: [set("details"), /^/],
    title: [set("abbr dfn"), /^/], datetime: [set("time"), /^/], display: [set("math"), /^(?:block|inline)$/],
    "data-lang": [set("code"), /^[\w+#.-]{1,30}$/], dir: [null, /^(?:ltr|rtl|auto)$/], lang: [null, /^[a-zA-Z0-9-]{1,35}$/],
  };

  function safeUrl(href: string): URL | null {
    let u: URL;
    try { u = new URL(href); } catch { return null; } // relative: it led somewhere inside the source
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u : null;
  }

  // The DOM's types don't narrow on nodeType.
  const isText = (n: Node): n is Text => n.nodeType === Node.TEXT_NODE;
  const isElement = (n: Node): n is Element => n.nodeType === Node.ELEMENT_NODE;

  function copy(from: Node, to: ParentNode, excerpts: readonly string[] | null, inTable: boolean): void {
    for (const node of from.childNodes) {
      if (isText(node)) { to.append(node.data); continue; }
      if (!isElement(node)) continue;
      const name = node.localName.toLowerCase();
      const math = node.namespaceURI === MATH_NS;
      if (DROP.has(name)) continue;
      if (name === "img") {
        const alt = (node.getAttribute("alt") ?? "").trim();
        if (alt) { const s = document.createElement("span"); s.className = "image"; s.textContent = "[Image: " + alt + "]"; to.append(s, " "); }
        continue;
      }
      if (excerpts && name === "div" && node.hasAttribute("data-excerpt")) {
        const raw = excerpts[Number(node.getAttribute("data-excerpt"))];
        const box = document.createElement("div");
        box.className = "excerpt";
        // Null: an excerpt can't refer to excerpts.
        if (raw !== undefined) copy(parse(raw), box, null, false);
        if (box.textContent?.trim()) to.append(box);
        continue;
      }
      if (math ? !MATH.has(name) : !KEEP.has(name)) { copy(node, to, excerpts, inTable); continue; }
      const url: URL | null = name === "a" ? safeUrl(node.getAttribute("href") ?? "") : null;
      if (name === "a" && !url) { copy(node, to, excerpts, inTable); continue; }
      const el = math ? document.createElementNS(MATH_NS, name) : document.createElement(name);
      for (const [attr, [on, ok]] of Object.entries(ATTRS)) {
        const v = node.getAttribute(attr);
        if (v !== null && (!on || on.has(name)) && ok.test(v)) el.setAttribute(attr, v);
      }
      copy(node, el, excerpts, inTable || name === "table");
      if (url && el instanceof HTMLAnchorElement) {
        el.href = url.href;
        el.target = "_blank";
        el.rel = "noopener noreferrer nofollow";
        // Say where a link leads, unless its text does.
        const place = url.protocol === "mailto:" ? url.pathname : url.host;
        if (!el.textContent?.includes(place)) {
          const s = document.createElement("span");
          s.className = "host";
          s.textContent = " (" + place + ")";
          el.append(s);
        }
      }
      if (name === "table" && !inTable) {
        const wide = document.createElement("div");
        wide.className = "wide";
        wide.tabIndex = 0;
        wide.append(el);
        to.append(wide);
      } else to.append(el);
    }
  }

  // An inert document: nothing in it loads or runs.
  const parse = (html: string): HTMLElement => new DOMParser().parseFromString("<!doctype html><body>" + html, "text/html").body;

  function into(target: Element, markdown: string): void {
    const { html, excerpts } = toHtml(markdown);
    const all = document.createDocumentFragment();
    copy(parse(html), all, excerpts, false);
    target.replaceChildren(all);
  }

  return { into };
})();
