import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { HOSTILE_MARKDOWN_FIXTURE } from "../../src/copilot-adapter/index.ts";
import { renderSafeMarkdown } from "../../src/web/markdown.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientMarkdownPath = path.resolve(__dirname, "../../src/web/assets/markdown.js");

function loadClientRenderer(): (source: string) => string {
  const code = fs.readFileSync(clientMarkdownPath, "utf8");
  const sandbox: { window: Record<string, unknown>; URL: typeof URL } = { window: {}, URL };
  vm.runInNewContext(code, sandbox);
  const fn = sandbox.window.renderSafeMarkdown;
  assert.equal(typeof fn, "function", "window.renderSafeMarkdown must be exposed by /assets/markdown.js");
  return fn as (source: string) => string;
}

test("renderSafeMarkdown escapes raw HTML and blocks unsafe link schemes (A-03)", () => {
  const html = renderSafeMarkdown(HOSTILE_MARKDOWN_FIXTURE);

  assert.match(html, /<h2>Safety Check<\/h2>/);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<[^>]*\bonerror\s*=/i);
  assert.match(html, /&lt;script&gt;window\.__xss = true;&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=&quot;x&quot; onerror=&quot;window.__xss = true&quot;&gt;/);

  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /href="data:/i);
  assert.match(html, /Blocked JS link: click me<br>/);
  assert.match(html, /Blocked data link: data link<br>/);

  assert.match(html, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">HTTPS<\/a>/);
  assert.match(html, /<a href="http:\/\/example\.com\/status" target="_blank" rel="noopener noreferrer">HTTP<\/a>/);
  assert.match(html, /<a href="mailto:team@example\.com" target="_blank" rel="noopener noreferrer">Email<\/a>/);
});

test("renderSafeMarkdown formats headings, code blocks, inline code, lists, and emphasis safely", () => {
  const input = [
    "# Title",
    "",
    "Paragraph with **bold**, *italic*, and `const x = <tag>;`.",
    "",
    "```ts",
    "const html = '<script>bad()</script>';",
    "```",
    "",
    "- Item 1",
    "- Item 2",
  ].join("\n");

  const html = renderSafeMarkdown(input);
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>const x = &lt;tag&gt;;<\/code>/);
  assert.match(html, /<pre><code class="language-ts">const html = &#39;&lt;script&gt;bad\(\)&lt;\/script&gt;&#39;;<\/code><\/pre>/);
  assert.match(html, /<ul><li>Item 1<\/li><li>Item 2<\/li><\/ul>/);
});

test("renderSafeMarkdown blocks obfuscated schemes such as mixed-case and whitespace-prefixed javascript:", () => {
  const input = [
    "[a](  JaVaScRiPt:alert(1))",
    "[b](vbscript:msgbox(1))",
    "[c](file:///etc/passwd)",
    "[d](/relative/path)",
  ].join("\n");

  const html = renderSafeMarkdown(input);
  assert.doesNotMatch(html, /<a\b/i);
});

test("client /assets/markdown.js matches server renderSafeMarkdown output for hostile and rich Markdown", () => {
  const clientRender = loadClientRenderer();
  assert.equal(clientRender(HOSTILE_MARKDOWN_FIXTURE), renderSafeMarkdown(HOSTILE_MARKDOWN_FIXTURE));

  const rich = "### Hello\n\nUse `npm test` and [Docs](https://example.com/a?x=1&y=2) or [bad](javascript:void(0)).";
  assert.equal(clientRender(rich), renderSafeMarkdown(rich));
});
