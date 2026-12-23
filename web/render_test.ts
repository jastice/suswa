// Runs in a browser (render_test.html), since the cleaning step needs a real DOM.
// render_test.sh runs it in headless Chrome.
"use strict";

interface Window { ran: number[] }

// A function, so that its names don't clash with the page's scripts, which are
// checked together with this one.
(() => {
window.ran = [];
const box = document.createElement("div");
document.body.append(box);
const show = (md: string): string => {
  suswaRender.into(box, md);
  return box.innerHTML.replaceAll(' target="_blank" rel="noopener noreferrer nofollow"', "").replaceAll(' tabindex="0"', "");
};
const fails: string[] = [];
let count = 0;
const is = (md: string, want: string): void => {
  count++;
  const got = show(md);
  if (got !== want) fails.push("FAIL " + JSON.stringify(md) + "\n  got  " + got + "\n  want " + want);
};
const ok = (cond: boolean, what: string): void => { count++; if (!cond) fails.push("FAIL " + what + "\n  got  " + box.innerHTML.slice(0, 500)); };

// Text and emphasis
is("Hello *there*, **you** and ***all***.", "<p>Hello <em>there</em>, <strong>you</strong> and <em><strong>all</strong></em>.</p>");
is("snake_case_name and 2 * 3 * 4", "<p>snake_case_name and 2 * 3 * 4</p>");
is("**a *b* c** ~~d~~ ~e~", "<p><strong>a <em>b</em> c</strong> <del>d</del> ~e~</p>");
is("**open and *half", "<p>**open and *half</p>");
is("one\ntwo\n\nthree", "<p>one<br>two</p><p>three</p>");
is("\\*not\\* `a * b` ``x ` y``", "<p>*not* <code>a * b</code> <code>x ` y</code></p>");
is("a < b && c > d &amp; &copy;", "<p>a &lt; b &amp;&amp; c &gt; d &amp; ©</p>");
is("List<Text> and Map<Text, Nat>", "<p>List&lt;Text&gt; and Map&lt;Text, Nat&gt;</p>");
is("\\(x_1 * y_1 * z\\) costs $5 or $6", "<p><code>x_1 * y_1 * z</code> costs $5 or $6</p>");
is("# Top #\n## Sub\ntext\n---\nmore\n\n***", "<h1>Top</h1><h2>Sub</h2><h2>text</h2><p>more</p><hr>");

// Links
is("[docs](https://a.example/x_(y)) here", '<p><a href="https://a.example/x_(y)">docs<span class="host"> (a.example)</span></a> here</p>');
is("see https://a.example/b_c_d.", '<p>see <a href="https://a.example/b_c_d">https://a.example/b_c_d</a>.</p>');
is("(https://a.example/x)", '<p>(<a href="https://a.example/x">https://a.example/x</a>)</p>');
is("[bank.example](https://evil.example/)", '<p><a href="https://evil.example/">bank.example<span class="host"> (evil.example)</span></a></p>');
is("[x](javascript:alert(1)) [y](/wiki/Boiler) [z](data:text/html,1)", "<p>x y z</p>");
is("![a cat](https://evil.example/?q=secret)", '<p><span class="image">[Image: a cat]</span> </p>');

// Code
is("```js\nif (a < b) {\n\n  x();\n}\n```\nafter", '<pre><code data-lang="js">if (a &lt; b) {\n\n  x();\n}\n</code></pre><p>after</p>');
is("```html\n<b>x</b>\n```", '<pre><code data-lang="html">&lt;b&gt;x&lt;/b&gt;\n</code></pre>');
is("```\nnever closed", "<pre><code>never closed\n</code></pre>");

// Lists
is("- a\n- b\n  - c\n  - d\n- e", "<ul><li>a</li><li>b<ul><li>c</li><li>d</li></ul></li><li>e</li></ul>");
is("1. a\n  - b\n2. c", "<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>");
is("3. a\n4. b", '<ol start="3"><li>a</li><li>b</li></ol>');
is("- a\n\n- b", "<ul><li><p>a</p></li><li><p>b</p></li></ul>");
is("Steps:\n1. a\n\n   ```\n   x\n   ```\n2. b", "<p>Steps:</p><ol><li>a<pre><code>x\n</code></pre></li><li>b</li></ol>");
is("- [ ] a\n- [x] b\n\nend", "<ul><li>☐ a</li><li>☑ b</li></ul><p>end</p>");
is("It was in\n1999. A good year", "<p>It was in<br>1999. A good year</p>");

// Quotes and tables
is("> a\n> - b\n\nc", "<blockquote><p>a</p><ul><li>b</li></ul></blockquote><p>c</p>");
is("| a | b |\n|---|--:|\n| 1 | `x|y` |\n| 2 \\| 3 |", '<div class="wide"><table><thead><tr><th>a</th><th align="right">b</th></tr></thead><tbody>' +
  '<tr><td>1</td><td align="right"><code>x|y</code></td></tr><tr><td>2 | 3</td><td align="right"></td></tr></tbody></table></div>');
is("a | b\nnot a table", "<p>a | b<br>not a table</p>");

// HTML excerpts
is("H<sub>2</sub>O and <kbd>Esc</kbd>", "<p>H<sub>2</sub>O and <kbd>Esc</kbd></p>");
is('From the wiki:\n\n<table class="infobox" style="float:right" onclick="ran.push(1)">\n  <tr>\n\n    <td colspan="2" id="x">Boiler</td></tr>\n</table>\n\nDone *now*.',
  '<p>From the wiki:</p><div class="excerpt"><div class="wide"><table>\n  <tbody><tr>\n\n    <td colspan="2">Boiler</td></tr>\n</tbody></table></div></div><p>Done <em>now</em>.</p>');
is('<h3>Use</h3>\n<p>A <a href="/wiki/Pump">pump</a> *not Markdown*.</p>\n\n<ul><li>x</li></ul>\n\nMine.',
  '<div class="excerpt"><h3>Use</h3>\n<p>A pump *not Markdown*.</p>\n\n<ul><li>x</li></ul></div><p>Mine.</p>');
is("<p>open</div></div>\n\nafter", '<div class="excerpt"><p>open</p></div><p>after</p>');
is("<details><summary>More</summary>\n\n**md** inside\n\n</details>", "<details><summary>More</summary>\n<p><strong>md</strong> inside</p></details>".replace("\n", ""));
is("<p><math display=\"block\"><mfrac><mi>a</mi><mn>2</mn></mfrac><annotation>\\frac a2</annotation></math></p>",
  '<div class="excerpt"><p><math display="block"><mfrac><mi>a</mi><mn>2</mn></mfrac></math></p></div>');
is('<div><img src="//evil.example/a.png" alt="A pump"><font color=red>red</font><!-- c --></div>', '<div class="excerpt"><div><span class="image">[Image: A pump]</span> red</div></div>');

// Attacks: each must leave no active content behind.
const attacks = [
  "<script>ran.push(1)</script>", "<img src=x onerror=ran.push(1)>", "<svg onload=ran.push(1)><script>ran.push(1)</script></svg>",
  "<p><iframe src='javascript:parent.ran.push(1)'></iframe></p>", "<a href=' java\nscript:ran.push(1)'>x</a>", "<a href='&#106;avascript:ran.push(1)'>x</a>",
  "<math><mtext><table><mglyph><style><img src=x onerror=ran.push(1)></style></mglyph></table></mtext></math>",
  "<svg></p><style><a title='</style><img src=x onerror=ran.push(1)>'>", "<noscript><p title='</noscript><img src=x onerror=ran.push(1)>'>",
  "<form><math><mtext></form><form><mglyph><style></math><img src onerror=ran.push(1)>", "<details open ontoggle=ran.push(1)><summary>x</summary>y</details>",
  "<div style='background:url(//evil.example/x)'>x</div>", "<style>@import '//evil.example/x'</style>", "<link rel=stylesheet href=//evil.example/x>",
  "<meta http-equiv=refresh content='0;url=//evil.example'>", "<base href=//evil.example>", "<video src=//evil.example/x autoplay></video>",
  "<input autofocus onfocus=ran.push(1)>", "<math href='javascript:ran.push(1)'><mi xlink:href='javascript:ran.push(1)'>x</mi></math>",
  "[x](<javascript:ran.push(1)>)", "`<img src=x onerror=ran.push(1)>`", "```\n</code></pre><img src=x onerror=ran.push(1)>\n```",
  "[a](https://x.example/\"onmouseover=\"ran.push(1))", "| <img src=x onerror=ran.push(1)> |\n|---|\n| <script>ran.push(1)</script> |",
  "<form action=//evil.example><button>Sign in</button></form>", "<object data=//evil.example></object><embed src=//evil.example>",
  "<div data-excerpt=0><div data-excerpt=0></div></div>",
];
const bad = "script,style,img,svg,iframe,object,embed,link,meta,base,form,input,button,video,audio,template,noscript,[style],[id],[class]:not(.excerpt,.wide,.host,.image),[src],[srcset],[action]";
for (const a of attacks) for (const md of [a, "text " + a, "- " + a, "> " + a]) {
  show(md);
  const names = [...box.querySelectorAll("*")].flatMap((e) => e.getAttributeNames());
  const hrefs = [...box.querySelectorAll("[href]")].map((e) => new URL(e.getAttribute("href") ?? "", document.baseURI).protocol);
  ok(!box.querySelector(bad) && !names.some((n) => n.startsWith("on") || n.includes(":")) &&
     hrefs.every((p) => ["http:", "https:", "mailto:"].includes(p)), "attack " + JSON.stringify(md));
}

// Hostile sizes must not hang the page.
const slow = ["*a ".repeat(30000), "[".repeat(50000), "`".repeat(3) + "a `` b ".repeat(20000), "<div>".repeat(20000), "> ".repeat(5000) + "x",
  "- ".repeat(5000) + "x", "**_~~".repeat(20000), "\\(".repeat(50000), "[a](".repeat(20000), "<a ".repeat(30000), "|a".repeat(20000) + "\n" + "|-".repeat(20000), "a\n<p>\n".repeat(5000), "<!--".repeat(30000), "- a\n\n".repeat(5000)];
for (const s of slow) {
  const t = performance.now();
  try { show(s); } catch (e) { ok(false, "threw " + e + " on " + JSON.stringify(s.slice(0, 12))); }
  const ms = performance.now() - t;
  ok(ms < 2000, "took " + Math.round(ms) + " ms: " + JSON.stringify(s.slice(0, 12)));
}

setTimeout(() => {
  box.remove();
  if (window.ran.length) fails.push("FAIL an attack ran a script");
  document.getElementById("log")!.textContent = fails.length ? fails.join("\n") + "\nFAILED " + fails.length + " of " + count : "PASSED " + count;
}, 300);
})();
