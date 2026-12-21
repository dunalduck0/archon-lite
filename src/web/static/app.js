// Archon-Lite live updates and in-page sending (C-02). Served as /static/app.js; pages
// have no inline script. Text from the server is only ever set with textContent, never
// parsed as markup (A-03). Without this script the forms work on their own.
"use strict";

// The device sign-in page (C-02): asks the same-origin status route until the sign-in is no
// longer pending, then reloads the page, which signs in or shows why not. Refresh does the same.
(() => {
  const page = document.querySelector("main[data-signin='device']");
  if (!page) return;
  const CHECK_MS = 1500;
  async function check() {
    try {
      const response = await fetch("/signin/device/status", { credentials: "same-origin", cache: "no-store" });
      const answer = response.ok ? await response.json() : null;
      if (answer && answer.status !== "pending") {
        location.replace("/signin/device");
        return;
      }
    } catch {
      // The server may be restarting: ask again.
    }
    setTimeout(check, CHECK_MS);
  }
  setTimeout(check, CHECK_MS);
})();

(() => {
  const ROLE_LABELS = { user: "You", assistant: "Copilot", notice: "Notice", tool: "Tool", question: "Question", answer: "Answer" };
  /** The most an answer may be, in characters, as the server renders it. */
  const ANSWER_LIMIT = 20000;
  const RUN_LABELS = {
    queued: "Queued",
    "waiting-capacity": "Waiting for capacity",
    running: "Running",
    waiting: "Waiting for your answer",
    stopped: "Stopped",
    blocked: "Blocked",
    done: "Done",
    failed: "Failed",
  };
  const EVENTS = [
    "snapshot",
    "session-changed",
    "runs-changed",
    "turn-started",
    "notice",
    "reply-delta",
    "tool-started",
    "tool-finished",
    "turn-finished",
    "turn-failed",
    "turn-stopped",
    "turn-waiting",
    "question",
    "answer",
    "turn-recovered",
    "partial",
    "reload",
  ];
  const SEND_FAILED = "The message could not be sent. Check that the server is running, then send again.";
  const LIVE_STOPPED = "Live updates stopped. Refresh the page to see the latest.";
  /** How long a failed or repeated history reload waits before trying again, and how many in a row it tries. */
  const RELOAD_RETRY_MS = 1000;
  const RELOAD_LIMIT = 3;

  const main = document.querySelector("main");
  // The device sign-in page has its own check above, and no streams.
  if (main && main.dataset.signin !== undefined) return;
  const sessionId = main ? main.dataset.session : undefined;
  const sidebar = document.querySelector("nav.sidebar");
  const list = document.querySelector("ul.sessions");
  const heading = document.querySelector("h1.session-title");
  const history = document.querySelector("ol.history");
  const form = document.querySelector("form.reply");
  const textarea = form ? form.querySelector("textarea") : null;
  const button = form ? form.querySelector("button") : null;
  const requestField = form ? form.querySelector("input[name='requestId']") : null;

  /** The open session as last shown; null on pages without one. */
  let view = null;
  /** The sequence of the last committed update shown, and the server process the page came from (C-02). */
  let cursor = null;
  let boot = "";
  let sending = false;

  /** Takes the view, sequence and server process a rendered session page names; false if it names none. */
  function adopt(page) {
    try {
      const next = JSON.parse(page.dataset.view || "null");
      if (!next || typeof next !== "object" || next.id !== sessionId) return false;
      view = next;
    } catch {
      return false;
    }
    cursor = Number(page.dataset.seq);
    boot = page.dataset.boot || "";
    return true;
  }
  if (main && sessionId) adopt(main);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function time(iso) {
    const date = new Date(iso);
    const shown = date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const node = el("time", "", shown);
    node.dateTime = date.toISOString();
    return node;
  }

  /** A run state as its label, with its class, as the server renders it. */
  function runState(tag, className, status) {
    return el(tag, className + " state-" + status, RUN_LABELS[status] || "");
  }

  // Sidebar ---------------------------------------------------------------

  function row(summary) {
    const link = el("a");
    link.href = "/sessions/" + encodeURIComponent(summary.id);
    if (summary.id === sessionId) link.setAttribute("aria-current", "page");
    const meta = el("span", "meta");
    meta.append(runState("span", "state", summary.status), " ", time(summary.lastActivity));
    link.append(el("span", "title", summary.title), meta);
    const item = el("li");
    item.append(link);
    return item;
  }

  function showEmpty(empty) {
    const note = sidebar ? sidebar.querySelector(".empty") : null;
    if (!empty && note) note.remove();
    if (empty && !note && sidebar) sidebar.append(el("p", "empty", "No sessions yet."));
  }

  function renderList(sessions) {
    if (!list) return;
    list.replaceChildren(...sessions.map(row));
    showEmpty(sessions.length === 0);
  }

  /** A changed session has the newest activity, so it moves to the top. */
  function upsert(summary) {
    if (!list) return;
    const href = "/sessions/" + encodeURIComponent(summary.id);
    for (const link of list.querySelectorAll("a")) {
      if (link.getAttribute("href") === href) link.closest("li").remove();
    }
    list.prepend(row(summary));
    showEmpty(false);
  }

  // Conversation ----------------------------------------------------------

  /** "name · arguments · status", leaving out an empty summary, as the server renders it. */
  function toolLabel(toolName, summary, status) {
    return [toolName, summary, status].filter((part) => part).join(" · ");
  }

  /** A closed, expandable tool entry; its output is literal text. */
  function toolEntry(toolName, summary, status, text) {
    const item = el("li", "message tool tool-" + status);
    const details = el("details");
    details.append(el("summary", "", toolLabel(toolName || "", summary || "", status || "")), el("pre", "text", text || ""));
    item.append(el("div", "role", "Tool"), details);
    return item;
  }

  /** A run's Stop or Resume, as the server renders it: a plain form post with the page's token. */
  function runControl(run, action) {
    const control = el("form", "run-control " + action);
    control.method = "post";
    control.action = "/sessions/" + encodeURIComponent(sessionId) + "/runs/" + encodeURIComponent(run.id) + "/" + action;
    control.append(formToken(), el("button", "", action === "stop" ? "Stop" : "Resume"));
    return control;
  }

  /** The page's anti-forgery token, as a hidden field. */
  function formToken() {
    const token = el("input");
    token.type = "hidden";
    token.name = "form_token";
    const signout = document.querySelector("form.signout input[name='form_token']");
    token.value = signout ? signout.value : "";
    return token;
  }

  /** The answer box under an open question of a waiting run, as the server renders it: a plain form post. */
  function answerForm(run) {
    const answer = el("form", "answer");
    answer.method = "post";
    answer.action = "/sessions/" + encodeURIComponent(sessionId) + "/runs/" + encodeURIComponent(run.id) + "/answer";
    const field = el("textarea");
    field.id = "answer-" + run.id;
    field.name = "answer";
    field.rows = 3;
    field.maxLength = ANSWER_LIMIT;
    field.required = true;
    const label = el("label", "", "Your answer");
    label.htmlFor = field.id;
    answer.append(formToken(), label, field, el("button", "", "Answer"));
    return answer;
  }

  /**
   * Which question entries are cancelled or open, by index: one followed by another of its run is
   * cancelled; its run's last is open while the run is asking, else cancelled; one followed by its
   * answer is neither. The server's rule.
   */
  function questionStates(messages) {
    const states = new Map();
    messages.forEach((m, index) => {
      if (m.role !== "question" || !m.runId) return;
      const next = messages.slice(index + 1).find((later) => later.runId === m.runId && (later.role === "question" || later.role === "answer"));
      if (next && next.role === "answer") return;
      const run = view ? view.runs.find((r) => r.id === m.runId) : undefined;
      states.set(index, !next && run && run.asking ? "open" : "cancelled");
    });
    return states;
  }

  /** The controls a run allows now. */
  function runControls(run) {
    const controls = [];
    if (run.canStop) controls.push(runControl(run, "stop"));
    if (run.canResume) controls.push(runControl(run, "resume"));
    return controls;
  }

  /** A blocked card's next action, by reason, as the server renders it. */
  const BLOCKED_NEXT_ACTIONS = {
    "context-lost": "Resume to start this task again in a fresh conversation that checks the working copy first, or Stop it.",
    "no-progress": "Check the working copy, then Resume to try again, or Stop it.",
  };
  const BLOCKED_BEHIND = "Resume is possible once nothing is queued behind it.";

  /** A blocked run's card: reason, last confirmed step and next action, as the server renders it. */
  function blockedCard(run) {
    if (!run.blocked) return [];
    const card = el("div", "blocked-card");
    card.setAttribute("role", "status");
    const step = run.blocked.lastStep;
    const next = (BLOCKED_NEXT_ACTIONS[run.blocked.reason] || "") + (run.canResume ? "" : " " + BLOCKED_BEHIND);
    card.append(
      el("p", "blocked-reason", run.blocked.notice),
      el("p", "last-step", "Last confirmed step: " + (step ? toolLabel(step.toolName, step.summary, step.status) : "none")),
      el("p", "next-action", next),
    );
    return [card];
  }

  function message(m, state) {
    if (m.role === "tool") return toolEntry(m.toolName, m.summary, m.status, m.text);
    const item = el("li", "message " + m.role);
    if (m.role === "notice") item.setAttribute("role", "alert");
    item.append(el("div", "role", ROLE_LABELS[m.role] || ""), el("div", "text", m.text));
    const run = m.runId && view ? view.runs.find((r) => r.id === m.runId) : undefined;
    if (!run) return item;
    // A run's prompt shows the run's state, its blocked card and its controls; its question, where it stands.
    if (m.role === "user") item.append(runState("div", "run-state", run.status), ...blockedCard(run), ...runControls(run));
    else if (m.role === "question" && state === "cancelled") item.append(el("div", "question-state", "Cancelled"));
    else if (m.role === "question" && state === "open" && run.state === "waiting") item.append(answerForm(run));
    return item;
  }

  /** Runs listed by their prompts' first lines, before the reply form; none: no list. */
  function renderRunList(className, heading, runs, after) {
    let section = document.querySelector("section." + className);
    if (runs.length === 0) {
      if (section) section.remove();
      return null;
    }
    if (!section) {
      section = el("section", className);
      section.setAttribute("aria-label", heading);
      if (after) after.after(section);
      else form.before(section);
    }
    const items = runs.map((run) => {
      const item = el("li", "", run.firstLine);
      item.dataset.run = run.id;
      item.append(runState("span", "run-state", run.status), ...runControls(run));
      return item;
    });
    const listNode = el("ol");
    listNode.append(...items);
    section.replaceChildren(el("h2", "", heading + " (" + runs.length + ")"), listNode);
    return section;
  }

  /** The runs waiting to start, oldest first, then those withdrawn before they started. */
  function renderQueued() {
    if (!form || !view) return;
    const queued = renderRunList("queued", "Queued", view.runs.filter((run) => run.state === "queued"), null);
    renderRunList("withdrawn", "Withdrawn", view.runs.filter((run) => run.state === "stopped" && !run.started), queued);
  }

  function renderStatus() {
    const line = document.querySelector("p.session-status");
    if (!line || !view) return;
    line.className = "session-status state-" + view.status;
    line.textContent = RUN_LABELS[view.status] || "";
  }

  function partial(text) {
    const item = el("li", "message assistant partial");
    item.setAttribute("aria-busy", "true");
    item.append(el("div", "role", "Copilot"), el("div", "text", text), el("div", "status", "Copilot is replying…"));
    return item;
  }

  /** The form waits only for its own send: a busy session queues the prompt (C-03). */
  function applyBusy() {
    if (!textarea || !button) return;
    textarea.disabled = sending;
    button.disabled = sending;
  }

  function renderSession() {
    if (!history || !view) return;
    if (heading) heading.textContent = view.title;
    document.title = view.title + " · Archon-Lite";
    // Entries the reader opened stay open, and an answer being typed stays, when the history is drawn again.
    const opened = new Set();
    history.querySelectorAll(":scope > li").forEach((item, index) => {
      const details = item.querySelector("details");
      if (details && details.open) opened.add(index);
    });
    const drafts = new Map();
    history.querySelectorAll("form.answer textarea").forEach((field) => drafts.set(field.id, field.value));
    const active = document.activeElement;
    const focused = active && active.closest && active.closest("form.answer") && history.contains(active) ? active : null;
    const focusedId = focused && focused.tagName === "TEXTAREA" ? focused.id : "";
    const selection = focusedId ? [focused.selectionStart, focused.selectionEnd] : null;
    const states = questionStates(view.messages);
    const items = view.messages.map((m, index) => message(m, states.get(index)));
    const executing = view.partial !== null;
    if (executing && view.runningTool) items.push(toolEntry(view.runningTool.toolName, view.runningTool.summary, "running", ""));
    if (executing) items.push(partial(view.partial || ""));
    items.forEach((item, index) => {
      const details = item.querySelector("details");
      if (details && opened.has(index)) details.open = true;
      const field = item.querySelector("form.answer textarea");
      if (field && drafts.has(field.id)) field.value = drafts.get(field.id);
    });
    history.replaceChildren(...items);
    const refocus = focusedId ? document.getElementById(focusedId) : null;
    if (refocus) {
      refocus.focus();
      if (selection) refocus.setSelectionRange(selection[0], selection[1]);
    }
    renderStatus();
    renderQueued();
    applyBusy();
  }

  /** A run's execution ended: as the server does, the call it cut off, then the reply kept, then any notice. */
  function ended(interrupted, partialText, notice) {
    if (interrupted) view.messages.push({ role: "tool", text: "", toolName: interrupted.toolName, summary: interrupted.summary, status: "interrupted" });
    if (partialText) view.messages.push({ role: "assistant", text: partialText });
    if (notice) view.messages.push({ role: "notice", text: notice });
    view.partial = null;
    view.runningTool = null;
  }

  function handle(type, data) {
    if (type === "snapshot") {
      if (data.sessions) renderList(data.sessions);
      if (data.session && data.session.id === sessionId) {
        view = data.session;
        cursor = data.session.eventSeq;
        renderSession();
      }
      return;
    }
    if (type === "session-changed") {
      upsert(data.session);
      return;
    }
    if (!view || data.id !== view.id) return;
    // A committed update is shown once: one at or before the cursor is already in the history (A-35).
    if (type !== "runs-changed" && typeof data.seq === "number") {
      if (cursor !== null && data.seq <= cursor) return;
      cursor = data.seq;
    }
    if (type === "runs-changed") {
      view.runs = data.runs;
      view.status = data.status;
    } else if (type === "partial") {
      // The end of a catch-up: the reply so far and the call in progress, as the server has them.
      view.partial = data.text;
      view.runningTool = data.runningTool;
      renderSession();
      caughtUp();
      return;
    } else if (type === "turn-started") {
      // A Resume continues a run whose prompt is already in the history.
      if (!data.resumed) view.messages.push({ role: "user", text: data.prompt, runId: data.runId });
      view.partial = "";
      view.runningTool = null;
    } else if (type === "notice") {
      view.messages.push({ role: "notice", text: data.text });
    } else if (type === "tool-started") {
      view.runningTool = { toolName: data.toolName, summary: data.summary };
    } else if (type === "tool-finished") {
      // The running entry becomes the finished one in the same place.
      view.messages.push({ role: "tool", text: data.text, toolName: data.toolName, summary: data.summary, status: data.status });
      view.runningTool = null;
    } else if (type === "reply-delta") {
      view.partial = (view.partial || "") + data.text;
      const text = history ? history.querySelector(".partial .text") : null;
      if (text) {
        text.textContent = view.partial;
        return;
      }
    } else if (type === "turn-finished") {
      view.messages.push({ role: "assistant", text: data.reply });
      view.partial = null;
      view.runningTool = null;
    } else if (type === "question" || type === "answer") {
      view.messages.push({ role: type, text: data.text, runId: data.runId });
    } else if (type === "turn-failed" || type === "turn-stopped" || type === "turn-waiting") {
      // A run waiting for its answer ends its execution without a notice.
      ended(data.interrupted, data.partial, type === "turn-waiting" ? null : data.notice);
    } else if (type === "turn-recovered") {
      // A restart cut the run off: what it kept, and the notice if that blocked it.
      ended(data.interrupted, data.partial, data.notice);
    }
    renderSession();
  }

  // Live connection ---------------------------------------------------------

  let status = null;
  function showStatus(text) {
    if (!main) return;
    if (!text) {
      if (status) status.remove();
      status = null;
      return;
    }
    if (!status) {
      status = el("p", "live hint");
      status.setAttribute("role", "status");
      main.append(status);
    }
    status.textContent = text;
  }

  // A session page's stream starts after the update the page shows; when the connection drops, the
  // browser resends the last update's ID and gets only what it missed (C-02, Flow 10). A server
  // that cannot continue from there says `reload`: the history is fetched again in place.
  let source = null;
  /** How the stream began ("live", or "reloaded" after a reload); "replayed" once it caught up after a drop. */
  let began = "live";
  let opens = 0;
  let reloads = 0;

  function connect(how) {
    began = how;
    opens = 0;
    const path = sessionId ? "/sessions/" + encodeURIComponent(sessionId) + "/events" : "/events";
    const stream = new EventSource(view && sessionId ? path + "?after=" + cursor + "&boot=" + encodeURIComponent(boot) : path);
    source = stream;
    for (const type of EVENTS) {
      stream.addEventListener(type, (event) => {
        if (type === "reload") {
          stream.close();
          void reload();
          return;
        }
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (data && typeof data === "object") handle(type, data);
      });
    }
    stream.addEventListener("open", () => {
      opens++;
      showStatus("");
    });
    stream.addEventListener("error", () => {
      if (source !== stream) return;
      showStatus(stream.readyState === EventSource.CLOSED ? LIVE_STOPPED : "Reconnecting to the server…");
    });
  }

  /** The catch-up ended: the page is current again. */
  function caughtUp() {
    reloads = 0;
    if (main) main.dataset.stream = opens > 1 ? "replayed" : began;
  }

  /** Fetches the session's page and shows its history and sequence, then streams from there (Flow 10). */
  async function reload() {
    source = null;
    if (++reloads > RELOAD_LIMIT) {
      showStatus(LIVE_STOPPED);
      return;
    }
    showStatus("Reloading the latest history…");
    let page;
    try {
      const response = await fetch("/sessions/" + encodeURIComponent(sessionId), { credentials: "same-origin", cache: "no-store", redirect: "manual" });
      // Signed out, or the session is gone: nothing to continue.
      if (!response.ok) {
        showStatus(LIVE_STOPPED);
        return;
      }
      page = new DOMParser().parseFromString(await response.text(), "text/html");
    } catch {
      // The server may still be restarting.
      reloads--;
      setTimeout(reload, RELOAD_RETRY_MS);
      return;
    }
    const fresh = page.querySelector("main[data-session]");
    if (!fresh || !adopt(fresh)) {
      showStatus(LIVE_STOPPED);
      return;
    }
    renderSession();
    setTimeout(() => connect("reloaded"), reloads > 1 ? RELOAD_RETRY_MS : 0);
  }

  // An open stream can outlive the browser going offline; it is dropped then and resumed from the
  // last update once the browser is back online, so nothing missed in between is lost.
  let paused = false;
  window.addEventListener("offline", () => {
    if (!source) return;
    source.close();
    source = null;
    paused = true;
    showStatus("Offline: the page catches up when the connection returns.");
  });
  window.addEventListener("online", () => {
    if (!paused) return;
    paused = false;
    connect(view && sessionId ? "replayed" : "live");
  });

  connect("live");

  // In-page sending -------------------------------------------------------

  function showError(text) {
    if (!form || !button) return;
    let note = form.querySelector(".error");
    if (!text) {
      if (note) note.remove();
      return;
    }
    if (!note) {
      note = el("p", "error");
      note.setAttribute("role", "alert");
      form.insertBefore(note, button);
    }
    note.textContent = text;
  }

  /** A new request ID: each accepted send gets its own, so a repeat of it is recognized (C-02, A-30). */
  function newRequestId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  }

  /** The server's own message from a refused send (400, 409, 413, 503, 404). */
  async function refusal(response) {
    try {
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const note = page.querySelector("form.reply .error") || page.querySelector("main .hint");
      const text = note ? note.textContent.trim() : "";
      if (text) return text;
    } catch {
      // fall through to the generic text
    }
    return SEND_FAILED;
  }

  if (form && textarea) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (sending) return;
      const body = new URLSearchParams(new FormData(form));
      sending = true;
      showError("");
      applyBusy();
      let problem = "";
      try {
        const response = await fetch(form.action, { method: "POST", body, redirect: "manual", credentials: "same-origin" });
        const accepted = response.type === "opaqueredirect" || response.ok;
        if (accepted) textarea.value = "";
        else problem = await refusal(response);
        // The ID is spent once a run was accepted for it: now, or earlier for other content (409).
        // After a refusal, an outage (503) or a lost answer the same one is sent again, so the
        // server recognizes a repeat.
        if (requestField && (accepted || response.status === 409)) requestField.value = newRequestId();
      } catch {
        problem = SEND_FAILED;
      }
      sending = false;
      showError(problem);
      applyBusy();
      if (!textarea.disabled) textarea.focus();
    });
  }
})();
