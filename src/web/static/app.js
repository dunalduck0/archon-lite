// Archon-Lite live updates and in-page sending (C-02). Served as /static/app.js; pages
// have no inline script. Text from the server is only ever set with textContent, never
// parsed as markup (A-03). Without this script the forms work on their own.
"use strict";

(() => {
  const ROLE_LABELS = { user: "You", assistant: "Copilot", notice: "Notice" };
  const EVENTS = ["snapshot", "session-changed", "turn-started", "notice", "reply-delta", "turn-finished", "turn-failed"];
  const SEND_FAILED = "The message could not be sent. Check that the server is running, then send again.";

  const main = document.querySelector("main");
  const sessionId = main ? main.dataset.session : undefined;
  const sidebar = document.querySelector("nav.sidebar");
  const list = document.querySelector("ul.sessions");
  const heading = document.querySelector("h1.session-title");
  const history = document.querySelector("ol.history");
  const form = document.querySelector("form.reply");
  const textarea = form ? form.querySelector("textarea") : null;
  const button = form ? form.querySelector("button") : null;

  /** The open session as the stream reports it; null until the first snapshot. */
  let view = null;
  let sending = false;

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

  // Sidebar ---------------------------------------------------------------

  function row(summary) {
    const link = el("a");
    link.href = "/sessions/" + encodeURIComponent(summary.id);
    if (summary.id === sessionId) link.setAttribute("aria-current", "page");
    const meta = el("span", "meta");
    meta.append(el("span", "state state-" + summary.state, summary.state), " ", time(summary.lastActivity));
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

  function message(m) {
    const item = el("li", "message " + m.role);
    if (m.role === "notice") item.setAttribute("role", "alert");
    item.append(el("div", "role", ROLE_LABELS[m.role] || ""), el("div", "text", m.text));
    return item;
  }

  function partial(text) {
    const item = el("li", "message assistant partial");
    item.setAttribute("aria-busy", "true");
    item.append(el("div", "role", "Copilot"), el("div", "text", text), el("div", "status", "Copilot is replying…"));
    return item;
  }

  function applyBusy() {
    if (!textarea || !button) return;
    const disabled = sending || (view !== null && view.state === "running");
    textarea.disabled = disabled;
    button.disabled = disabled;
  }

  function renderSession() {
    if (!history || !view) return;
    if (heading) heading.textContent = view.title;
    document.title = view.title + " · Archon-Lite";
    const items = view.messages.map(message);
    if (view.state === "running") items.push(partial(view.partial || ""));
    history.replaceChildren(...items);
    applyBusy();
  }

  function handle(type, data) {
    if (type === "snapshot") {
      if (data.sessions) renderList(data.sessions);
      if (data.session && data.session.id === sessionId) {
        view = data.session;
        renderSession();
      }
      return;
    }
    if (type === "session-changed") {
      upsert(data.session);
      if (view && data.session.id === view.id && data.session.state !== view.state) {
        view.state = data.session.state;
        renderSession();
      }
      return;
    }
    if (!view || data.id !== view.id) return;
    if (type === "turn-started") {
      view.messages.push({ role: "user", text: data.prompt });
      view.state = "running";
      view.partial = "";
      view.notice = null;
    } else if (type === "notice") {
      view.messages.push({ role: "notice", text: data.text });
    } else if (type === "reply-delta") {
      view.partial = (view.partial || "") + data.text;
      const text = history ? history.querySelector(".partial .text") : null;
      if (text) {
        text.textContent = view.partial;
        return;
      }
    } else if (type === "turn-finished") {
      view.messages.push({ role: "assistant", text: data.reply });
      view.state = "idle";
      view.partial = null;
    } else if (type === "turn-failed") {
      if (data.partial) view.messages.push({ role: "assistant", text: data.partial });
      view.messages.push({ role: "notice", text: data.notice });
      view.state = "failed";
      view.partial = null;
      view.notice = data.notice;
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

  // A reconnection starts with a fresh snapshot, which replaces what is shown.
  const source = new EventSource(sessionId ? "/sessions/" + encodeURIComponent(sessionId) + "/events" : "/events");
  for (const type of EVENTS) {
    source.addEventListener(type, (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (data && typeof data === "object") handle(type, data);
    });
  }
  source.addEventListener("open", () => showStatus(""));
  source.addEventListener("error", () => {
    showStatus(
      source.readyState === EventSource.CLOSED
        ? "Live updates stopped. Refresh the page to see the latest."
        : "Reconnecting to the server…",
    );
  });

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

  /** The server's own message from a refused send (409 busy, 400, 413, 404). */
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
        if (response.type === "opaqueredirect" || response.ok) textarea.value = "";
        else problem = await refusal(response);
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
