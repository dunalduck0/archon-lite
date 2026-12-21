import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { computeWorstPrState, renderSessionPage } from "../../src/web/templates.ts";
import type { PullRequestRecord, RunSnapshot, SessionSnapshot } from "../../src/sessions/types.ts";
import { createTestApp, signInTestMember } from "../helpers/test-app.ts";

const clientSource = fs.readFileSync(new URL("../../src/web/assets/app.js", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../../src/web/assets/styles.css", import.meta.url), "utf8");

// A deliberately small DOM boundary: execute the shipped client, not extracted functions.
class Element {
  attributes = new Map<string, string>();
  children: Element[] = [];
  private text = "";
  get textContent() { return this.text; }
  set textContent(value: string) { this.text = value; this.children = []; }
  className = "";
  hidden = false;
  open = true;
  dataset: Record<string, string> = {};
  classList = { contains: () => false, add: () => {}, toggle: () => {} };
  readonly tagName: string;
  constructor(tagName = "div") { this.tagName = tagName; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  appendChild(child: Element) { this.children.push(child); return child; }
  querySelector(selector: string): Element | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): Element[] {
    const match = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector);
    return this.children.flatMap((child) => [
      ...(match && child.attributes.has(match[1]!) &&
        (match[2] === undefined || child.getAttribute(match[1]!) === match[2]) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  addEventListener() {}
}

function clientHarness(mode: "home" | "session") {
  const elements = new Map<string, Element>();
  const messages = new Element();
  messages.setAttribute("data-session-id", "session-a");
  if (mode === "session") {
    elements.set("[data-messages][data-session-id]", messages);
    elements.set("[data-files-panel]", new Element());
    elements.set("[data-files-count]", new Element());
    elements.set("[data-files-panel-body]", new Element());
  } else {
    elements.set("[data-home-stream]", new Element());
  }
  const events = new Map<string, (event: { data: string }) => void>();
  const windowEvents = new Map<string, () => void>();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  let ready = () => {};
  let requests = 0;
  let responseStatus = 200;
  let artifacts: unknown[] = [];
  let resolveFetch: (() => void) | undefined;
  let hold = false;
  let closed = false;
  const document = {
    documentElement: new Element(),
    body: new Element(),
    querySelector: (selector: string) => elements.get(selector) ?? null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: (tag: string) => new Element(tag),
    addEventListener: (_name: string, callback: () => void) => { ready = callback; },
  };
  vm.runInNewContext(clientSource, {
    document,
    window: { addEventListener: (name: string, callback: () => void) => {
      const previous = windowEvents.get(name);
      windowEvents.set(name, () => { previous?.(); callback(); });
    } },
    AbortController,
    CSS: { escape: (value: string) => value },
    EventSource: class {
      addEventListener(name: string, callback: (event: { data: string }) => void) { events.set(name, callback); }
      close() { closed = true; }
    },
    setInterval: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
    clearInterval: (id: number) => timers.delete(id),
    fetch: async () => {
      requests += 1;
      if (hold) await new Promise<void>((resolve) => { resolveFetch = resolve; });
      return { ok: responseStatus === 200, status: responseStatus, json: async () => ({ artifacts }) };
    },
  });
  ready();
  return {
    elements, timers, windowEvents,
    emit: (name: string, payload: unknown) => events.get(name)?.({ data: JSON.stringify(payload) }),
    tick: () => { for (const callback of [...timers.values()]) callback(); },
    requests: () => requests,
    closed: () => closed,
    hold: () => { hold = true; },
    release: () => { hold = false; resolveFetch?.(); },
    rejectAuth: () => { responseStatus = 403; },
    artifacts: (entries: unknown[]) => { artifacts = entries; },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("UI named PR waiting messages replace generic copy on SSE updates and reset when absent", async () => {
  const client = clientHarness("session");
  await settle();
  const waiting = new Element();
  waiting.setAttribute("data-run-pr-waiting", "run-a");
  client.elements.get("[data-messages][data-session-id]")!.appendChild(waiting);
  client.emit("run.status", {
    runId: "run-a", status: "waiting",
    run: { authorId: "alice", waitingReason: "pr", waitingMessage: "Waiting for CI: <build> and review by @bob" },
  });
  assert.equal(waiting.hidden, false);
  assert.equal(waiting.textContent, "Waiting for CI: <build> and review by @bob");
  client.emit("run.status", { runId: "run-a", status: "waiting", run: { waitingReason: "pr" } });
  assert.equal(waiting.textContent, "Waiting for pull request checks and review...");
  client.emit("run.status", { runId: "run-a", status: "running", run: {} });
  assert.equal(waiting.hidden, true);
  client.windowEvents.get("pagehide")?.();
});

test("UI named PR waiting messages are escaped/redacted on initial render, with legacy fallback", () => {
  const run: RunSnapshot & { waitingMessage?: string } = {
    id: "run-a", sessionId: "s", authorId: "alice", authorLogin: "alice", prompt: "",
    userTurnId: "u", assistantTurnId: "a", status: "waiting", attemptId: 1,
    waitingReason: "pr", createdAt: "2026-12-21",
    waitingMessage: "Waiting for <build> and @bob; token=supersecret",
  };
  const session: SessionSnapshot = {
    id: "s", title: "PR waiting", repository: null, creatorId: "alice", creatorLogin: "alice",
    turnHolderId: "alice", turnHolderLogin: "alice", participants: [], createdAt: "", updatedAt: "",
    lastEventSeq: 0, runs: [run],
    turns: [{ id: "a", role: "assistant", content: "", authorId: "alice", authorLogin: "alice", runId: "run-a", createdAt: "" }],
  };
  const html = renderSessionPage({ session, sessions: [], nonce: "test" });
  assert.match(html, /Waiting for &lt;build&gt; and @bob/);
  assert.doesNotMatch(html, /supersecret/);
  delete run.waitingMessage;
  assert.match(renderSessionPage({ session, sessions: [], nonce: "test" }), /Waiting for pull request checks and review/);
});

test("UI Files refresh during quiet running periods, serialize requests and stop after pagehide/auth loss", async () => {
  const client = clientHarness("session");
  assert.ok(client.timers.size > 0, "Files need a bounded periodic refresh, not only terminal SSE events");
  await settle();
  const initial = client.requests();
  client.hold();
  client.tick();
  client.tick();
  assert.equal(client.requests(), initial + 1, "overlapping refreshes must be coalesced");
  client.release();
  await settle();
  client.tick();
  await settle();
  assert.equal(client.requests(), initial + 2);
  client.windowEvents.get("pagehide")?.();
  assert.equal(client.timers.size, 0);
  assert.equal(client.closed(), true);
  client.tick();
  assert.equal(client.requests(), initial + 2);

  const denied = clientHarness("session");
  await settle();
  denied.rejectAuth();
  denied.tick();
  await settle();
  assert.equal(denied.timers.size, 0, "revocation must stop file polling");
});

test("UI Files polling renders new links safely and preserves collapsed folders during changes", async () => {
  const client = clientHarness("session");
  await settle();
  const entry = {
    virtualPath: "__proto__/new <file>.ts", name: "new <file>.ts", viewable: true,
    kind: "code", runId: "run", authorLogin: "alice", modifiedAt: "2026-12-21",
  };
  client.artifacts([entry]);
  client.tick();
  await settle();
  const body = client.elements.get("[data-files-panel-body]")!;
  const link = body.querySelector('[data-artifact-link="__proto__/new <file>.ts"]');
  assert.ok(link, "new SDK files must appear without a lifecycle event");
  assert.equal(link.textContent, "new <file>.ts", "filenames remain text, never HTML");
  const folder = body.querySelector('[data-files-directory="__proto__/"]')!;
  folder.open = false;
  client.artifacts([entry, { ...entry, name: "next.ts", virtualPath: "__proto__/next.ts" }]);
  client.tick();
  await settle();
  assert.equal(body.querySelector('[data-files-directory="__proto__/"]')?.open, false);
  client.windowEvents.get("pagehide")?.();
});

test("UI Home snapshot repairs absent marks after connect/reconnect and live updates use text nodes", () => {
  const client = clientHarness("home");
  const row = new Element();
  const marks = new Element();
  marks.setAttribute("data-session-pr-marks", "");
  row.appendChild(marks);
  client.elements.set('[data-session-row="session-a"]', row);
  const pr = { intentId: "intent-a", prNumber: 7, repo: "owner/repo", status: "merged", title: "<img onerror=alert(1)>" };
  client.emit("home.snapshot", { sessions: [{ id: "session-a", pullRequests: [pr] }] });
  assert.equal(marks.children.length, 1, "snapshot must repair missed PR events");
  assert.equal(marks.children[0]?.textContent, "#7 merged");
  client.emit("pr.updated", { sessionId: "session-a", pullRequest: { ...pr, status: "ci_failed" } });
  assert.equal(marks.children.length, 1);
  assert.equal(marks.children[0]?.textContent, "#7 ci_failed");
  client.emit("home.snapshot", { sessions: [{ id: "session-a", pullRequests: [pr] }] });
  assert.equal(marks.children.length, 1, "reconnect must replace stale marks without duplicating them");
  assert.equal(marks.children[0]?.textContent, "#7 merged");
});

test("UI authenticated error pages retain the closed avatar menu without exposing it anonymously", async () => {
  const app = createTestApp({ env: { HOST: "127.0.0.1", PORT: "0" } });
  try {
    const address = await app.start();
    const { cookie } = await signInTestMember(app.identity, "1001");
    for (const route of ["/", "/missing", "/sessions/missing", "/assets/missing"]) {
      const response = await fetch(address.url + route, { headers: { Cookie: cookie } });
      const html = await response.text();
      assert.match(html, /data-avatar-menu/, route);
      assert.doesNotMatch(html, /<details[^>]*data-avatar-menu[^>]*\sopen(?:[ >])/, route);
      assert.match(html, /data-logout-form/, route);
    }
    const anonymous = await fetch(address.url + "/assets/missing");
    assert.doesNotMatch(await anonymous.text(), /data-avatar-menu/);
  } finally {
    await app.stop();
  }
});

test("UI merged PR worst-state dot is green, while failures outrank merges", () => {
  const pr = (status: PullRequestRecord["status"]): PullRequestRecord => ({
    intentId: status, sessionId: "s", runId: "r", repo: "o/r", branch: "b", title: "PR",
    status, prNumber: 1, url: null, headSha: "", createdByGithubId: "a",
    repairAttempts: 0, createdAt: "", updatedAt: "",
  });
  assert.equal(computeWorstPrState([pr("merged")]).color, "green");
  assert.equal(computeWorstPrState([pr("merged"), pr("ci_failed")]).color, "red");
});

function variables(selector: string): Map<string, string> {
  const block = css.slice(css.indexOf(selector));
  const body = block.slice(block.indexOf("{") + 1, block.indexOf("}"));
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    assert.match(hex, /^#[0-9a-f]{6}$/i);
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((s) => s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
  };
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("UI syntax palettes and status text meet AA, and status dots meet non-text contrast in both themes", () => {
  const light = variables(":root,");
  const dark = new Map([...light, ...variables('[data-theme="dark"]')]);
  const system = new Map([...light, ...variables('[data-theme-pref="system"]')]);
  for (const [theme, vars] of [["light", light], ["dark", dark], ["system dark", system]] as const) {
    for (const token of ["comment", "string", "kw", "number"]) {
      const fg = vars.get("--syntax-" + token);
      assert.ok(fg, `${theme}: missing ${token} palette`);
      assert.ok(contrast(fg, vars.get("--bg-code")!) >= 4.5, `${theme}: ${token} must meet AA`);
      if (theme !== "light") assert.notEqual(fg, light.get("--syntax-" + token));
    }
    for (const status of ["ok", "warn", "err", "idle", "waiting", "blocked"]) {
      const fg = vars.get(`--status-${status}-text`)!;
      const bg = vars.get(`--status-${status}-bg`)!;
      assert.ok(fg && bg, `${theme}: missing ${status} status palette`);
      assert.ok(contrast(fg, bg) >= 4.5, `${theme}: ${status} status text`);
    }
    for (const dot of ["red", "yellow", "green", "gray"]) {
      const color = vars.get("--dot-" + dot)!;
      assert.ok(color, `${theme}: missing ${dot} dot palette`);
      for (const bg of ["--bg", "--bg-surface", "--bg-sidebar"]) {
        assert.ok(contrast(color, vars.get(bg)!) >= 3, `${theme}: ${dot} on ${bg}`);
      }
    }
  }
  for (const selector of [".pr-item-ref", ".pr-mark", ".file-tree-link", ".file-tree-dir-name", ".viewer-title"]) {
    assert.match(css, new RegExp(selector.replace(".", "\\.") + "[^{}]*[,{][^{}]*font-family: var\\(--font-mono\\)"));
  }
  for (const token of ["comment", "string", "kw", "number"]) {
    assert.match(css, new RegExp(`\\.hl-${token}\\s*\\{[^}]*color: var\\(--syntax-${token}\\)`));
  }
  for (const dot of ["red", "yellow", "green", "gray"]) {
    assert.match(css, new RegExp(`\\.pr-dot--${dot}\\s*\\{[^}]*background: var\\(--dot-${dot}\\)`));
  }
  for (const selector of [".pr-mark--merged", ".pr-badge--merged", ".pr-state-badge--merged"]) {
    const block = css.slice(css.indexOf(selector)).split("}")[0]!;
    assert.match(block, /background: var\(--status-ok-bg\)/);
    assert.match(block, /color: var\(--status-ok-text\)/);
  }
});
