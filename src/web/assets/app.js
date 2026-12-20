(function () {
  "use strict";

  var THEME_STORAGE_KEY = "archon-lite-theme";

  function readStoredThemePref() {
    try {
      var stored = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "light" || stored === "dark" || stored === "system") {
        return stored;
      }
    } catch (_) {}
    return "system";
  }

  function resolveTheme(pref) {
    if (pref === "light" || pref === "dark") {
      return pref;
    }
    var prefersDark =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    return prefersDark ? "dark" : "light";
  }

  function applyTheme(pref) {
    var normalized = pref === "light" || pref === "dark" ? pref : "system";
    var resolved = resolveTheme(normalized);
    var root = document.documentElement;
    root.dataset.themePref = normalized;
    root.dataset.theme = resolved;

    var buttons = document.querySelectorAll("[data-theme-option]");
    for (var i = 0; i < buttons.length; i += 1) {
      var btn = buttons[i];
      var opt = btn.getAttribute("data-theme-option");
      btn.setAttribute("aria-pressed", opt === normalized ? "true" : "false");
    }
  }

  function initTheme() {
    applyTheme(readStoredThemePref());

    var buttons = document.querySelectorAll("[data-theme-option]");
    for (var i = 0; i < buttons.length; i += 1) {
      buttons[i].addEventListener("click", function (event) {
        var opt = event.currentTarget.getAttribute("data-theme-option") || "system";
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, opt);
        } catch (_) {}
        applyTheme(opt);
      });
    }

    if (typeof window.matchMedia === "function") {
      var media = window.matchMedia("(prefers-color-scheme: dark)");
      var onMediaChange = function () {
        if (readStoredThemePref() === "system") {
          applyTheme("system");
        }
      };
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", onMediaChange);
      } else if (typeof media.addListener === "function") {
        media.addListener(onMediaChange);
      }
    }

    window.addEventListener("storage", function (event) {
      if (event.key === THEME_STORAGE_KEY || event.key === null) {
        applyTheme(readStoredThemePref());
      }
    });
  }

  function initSidebar() {
    var toggles = document.querySelectorAll("[data-sidebar-toggle]");
    var updateExpanded = function () {
      var expanded = !document.body.classList.contains("sidebar-collapsed");
      for (var i = 0; i < toggles.length; i += 1) {
        toggles[i].setAttribute("aria-expanded", expanded ? "true" : "false");
      }
    };

    for (var i = 0; i < toggles.length; i += 1) {
      toggles[i].addEventListener("click", function () {
        document.body.classList.toggle("sidebar-collapsed");
        updateExpanded();
      });
    }
    updateExpanded();
  }

  function setHeaderStatus(status) {
    var badge = document.querySelector("[data-session-status]");
    if (!badge) {
      return;
    }
    badge.className = "status-pill status-pill--" + status;
    badge.textContent = status;
  }

  function upsertTurn(messagesEl, turn, run) {
    var empty = messagesEl.querySelector("[data-empty-conversation]");
    if (empty) {
      empty.remove();
    }

    var article = messagesEl.querySelector('[data-turn-id="' + CSS.escape(turn.id) + '"]');
    if (!article) {
      article = document.createElement("article");
      article.className = "message message--" + turn.role;
      article.setAttribute("data-turn-id", turn.id);
      if (turn.runId) {
        article.setAttribute("data-run-id", turn.runId);
      }

      var roleEl = document.createElement("div");
      roleEl.className = "message-role";
      roleEl.textContent = turn.role === "user" ? "You" : "Assistant";
      article.appendChild(roleEl);

      var bodyEl = document.createElement("div");
      bodyEl.className = "message-body markdown-body";
      bodyEl.setAttribute("data-turn-content", turn.id);
      article.appendChild(bodyEl);

      if (turn.role === "assistant" && turn.runId) {
        var metaEl = document.createElement("div");
        metaEl.className = "run-meta";
        metaEl.setAttribute("data-run-meta", turn.runId);

        var badgeEl = document.createElement("span");
        badgeEl.className = "status-pill status-pill--" + (run ? run.status : "queued");
        badgeEl.setAttribute("data-run-badge", turn.runId);
        badgeEl.textContent = run ? run.status : "queued";
        metaEl.appendChild(badgeEl);

        var errEl = document.createElement("div");
        errEl.className = "run-error";
        errEl.setAttribute("role", "alert");
        errEl.setAttribute("data-run-error", turn.runId);
        errEl.hidden = true;
        metaEl.appendChild(errEl);

        article.appendChild(metaEl);
      }

      messagesEl.appendChild(article);
    }

    var contentEl = article.querySelector('[data-turn-content="' + CSS.escape(turn.id) + '"]');
    if (contentEl) {
      if (turn.role === "assistant") {
        var renderMd = typeof window.renderSafeMarkdown === "function" ? window.renderSafeMarkdown : null;
        if (renderMd) {
          contentEl.innerHTML = renderMd(turn.content || "");
        } else {
          contentEl.textContent = turn.content || "";
        }
      } else {
        contentEl.textContent = "";
        var p = document.createElement("p");
        p.textContent = turn.content || "";
        contentEl.appendChild(p);
      }
    }

    if (run) {
      updateRunStatus(messagesEl, run.id, run.status, run.errorMessage);
    }
  }

  function updateRunStatus(messagesEl, runId, status, errorMessage) {
    var badge = messagesEl.querySelector('[data-run-badge="' + CSS.escape(runId) + '"]');
    if (badge) {
      badge.className = "status-pill status-pill--" + status;
      badge.textContent = status;
    }
    var errEl = messagesEl.querySelector('[data-run-error="' + CSS.escape(runId) + '"]');
    if (errEl) {
      if (status === "failed" && errorMessage) {
        errEl.textContent = errorMessage;
        errEl.hidden = false;
      } else if (status !== "failed") {
        errEl.textContent = "";
        errEl.hidden = true;
      }
    }
    setHeaderStatus(status);
  }

  function initSessionStream() {
    var messagesEl = document.querySelector("[data-messages][data-session-id]");
    if (!messagesEl) {
      return;
    }
    var sessionId = messagesEl.getAttribute("data-session-id");
    if (!sessionId) {
      return;
    }

    var eventSource = new EventSource("/sessions/" + encodeURIComponent(sessionId) + "/events");

    eventSource.addEventListener("snapshot", function (event) {
      try {
        var snapshot = JSON.parse(event.data);
        var runById = {};
        if (Array.isArray(snapshot.runs)) {
          for (var r = 0; r < snapshot.runs.length; r += 1) {
            runById[snapshot.runs[r].id] = snapshot.runs[r];
          }
        }
        if (Array.isArray(snapshot.turns)) {
          for (var t = 0; t < snapshot.turns.length; t += 1) {
            var turn = snapshot.turns[t];
            upsertTurn(messagesEl, turn, turn.runId ? runById[turn.runId] : null);
          }
        }
      } catch (_) {}
    });

    eventSource.addEventListener("run.queued", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (payload.userTurn) {
          upsertTurn(messagesEl, payload.userTurn, payload.run);
        }
        if (payload.assistantTurn) {
          upsertTurn(messagesEl, payload.assistantTurn, payload.run);
        }
      } catch (_) {}
    });

    eventSource.addEventListener("assistant.delta", function (event) {
      try {
        var payload = JSON.parse(event.data);
        var contentEl = messagesEl.querySelector(
          '[data-turn-content="' + CSS.escape(payload.turnId) + '"]',
        );
        if (contentEl) {
          var renderMd = typeof window.renderSafeMarkdown === "function" ? window.renderSafeMarkdown : null;
          if (renderMd) {
            contentEl.innerHTML = renderMd(payload.content || "");
          } else {
            contentEl.textContent = payload.content || "";
          }
        }
      } catch (_) {}
    });

    eventSource.addEventListener("run.status", function (event) {
      try {
        var payload = JSON.parse(event.data);
        updateRunStatus(messagesEl, payload.runId, payload.status, payload.errorMessage);
      } catch (_) {}
    });

    var closeStream = function () {
      eventSource.close();
    };
    window.addEventListener("beforeunload", closeStream);
    window.addEventListener("pagehide", closeStream);

    var form = document.querySelector("[data-prompt-form]");
    var input = document.getElementById("prompt-input");
    var errorEl = document.querySelector("[data-form-error]");

    if (form && input) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var promptValue = input.value;
        if (promptValue.trim().length > 0) {
          input.value = "";
        }

        fetch(form.action, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ prompt: promptValue }),
        })
          .then(function (res) {
            return res.json().then(function (body) {
              return { status: res.status, body: body };
            });
          })
          .then(function (result) {
            if (result.status >= 400) {
              if (errorEl) {
                errorEl.textContent = (result.body && result.body.error) || "Failed to submit prompt.";
                errorEl.hidden = false;
              }
              if (input.value === "" && promptValue.trim().length > 0) {
                input.value = promptValue;
              }
              return;
            }
            if (errorEl) {
              errorEl.textContent = "";
              errorEl.hidden = true;
            }
          })
          .catch(function () {
            if (errorEl) {
              errorEl.textContent = "Unable to reach the local server.";
              errorEl.hidden = false;
            }
            if (input.value === "" && promptValue.trim().length > 0) {
              input.value = promptValue;
            }
          });
      });
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    initTheme();
    initSidebar();
    initSessionStream();
  });
})();
