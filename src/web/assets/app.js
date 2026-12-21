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

  function canStopRun(status) {
    return status === "running" || status === "waiting" || status === "blocked";
  }

  function buildRunControls(controlsEl, sessionId, runId, status, isAuthor) {
    controlsEl.textContent = "";
    if (!isAuthor) {
      return;
    }
    var encodedSession = encodeURIComponent(sessionId);
    var encodedRun = encodeURIComponent(runId);

    if (canStopRun(status)) {
      var stopForm = document.createElement("form");
      stopForm.className = "inline-action-form";
      stopForm.method = "POST";
      stopForm.action = "/sessions/" + encodedSession + "/runs/" + encodedRun + "/stop";
      stopForm.setAttribute("data-run-action", "stop");
      stopForm.setAttribute("data-run-id", runId);

      var stopBtn = document.createElement("button");
      stopBtn.type = "submit";
      stopBtn.className = "btn btn-danger btn-sm";
      stopBtn.setAttribute("data-stop-run", runId);
      stopBtn.textContent = "Stop";
      stopForm.appendChild(stopBtn);
      controlsEl.appendChild(stopForm);
    }

    if (status === "stopped") {
      var resumeForm = document.createElement("form");
      resumeForm.className = "inline-action-form";
      resumeForm.method = "POST";
      resumeForm.action = "/sessions/" + encodedSession + "/runs/" + encodedRun + "/resume";
      resumeForm.setAttribute("data-run-action", "resume");
      resumeForm.setAttribute("data-run-id", runId);

      var resumeBtn = document.createElement("button");
      resumeBtn.type = "submit";
      resumeBtn.className = "btn btn-secondary btn-sm";
      resumeBtn.setAttribute("data-resume-run", runId);
      resumeBtn.textContent = "Resume";
      resumeForm.appendChild(resumeBtn);
      controlsEl.appendChild(resumeForm);
    }
  }

  function createRunQuestionElement(sessionId, runId, isAuthor, authorLogin) {
    var encodedSession = encodeURIComponent(sessionId);
    var encodedRun = encodeURIComponent(runId);

    var wrap = document.createElement("div");
    wrap.className = "run-question";
    wrap.setAttribute("data-run-question", runId);
    wrap.hidden = true;

    var label = document.createElement("div");
    label.className = "run-question-label";
    label.textContent = "Question from assistant";
    wrap.appendChild(label);

    var promptP = document.createElement("p");
    promptP.className = "run-question-prompt";
    promptP.setAttribute("data-run-question-text", runId);
    wrap.appendChild(promptP);

    if (isAuthor) {
      var form = document.createElement("form");
      form.className = "answer-form";
      form.method = "POST";
      form.action = "/sessions/" + encodedSession + "/runs/" + encodedRun + "/answer";
      form.setAttribute("data-run-action", "answer");
      form.setAttribute("data-run-id", runId);

      var input = document.createElement("input");
      input.type = "text";
      input.name = "answer";
      input.className = "text-input answer-input";
      input.placeholder = "Type your answer...";
      input.autocomplete = "off";
      input.setAttribute("data-answer-input", runId);
      form.appendChild(input);

      var submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "btn btn-primary btn-sm";
      submitBtn.setAttribute("data-answer-submit", runId);
      submitBtn.textContent = "Answer";
      form.appendChild(submitBtn);

      wrap.appendChild(form);
    } else {
      var readonlyNote = document.createElement("p");
      readonlyNote.className = "run-question-readonly";
      readonlyNote.setAttribute("data-run-question-readonly", runId);
      readonlyNote.textContent = "Waiting for " + (authorLogin || "author") + " to answer.";
      wrap.appendChild(readonlyNote);
    }

    return wrap;
  }

  function applyTurnHolder(messagesEl, turnHolderId, turnHolderLogin, currentUserId) {
    messagesEl.setAttribute("data-turn-holder-id", turnHolderId || "");
    var isHolder = Boolean(currentUserId && turnHolderId === currentUserId);

    var holderLoginEl = document.querySelector("[data-turn-holder-login]");
    if (holderLoginEl && turnHolderLogin) {
      holderLoginEl.textContent = turnHolderLogin;
    }

    var claimForm = document.querySelector("[data-claim-turn-form]");
    if (claimForm) {
      claimForm.hidden = isHolder;
    }

    var lockNotice = document.querySelector("[data-turn-lock-notice]");
    if (lockNotice) {
      lockNotice.hidden = isHolder;
      if (!isHolder && turnHolderLogin) {
        lockNotice.textContent =
          turnHolderLogin + " currently holds the turn. Click Claim turn to submit prompts.";
      }
    }

    var promptInput = document.getElementById("prompt-input");
    if (promptInput) {
      promptInput.disabled = !isHolder;
      promptInput.placeholder = isHolder
        ? "Send a prompt..."
        : "Claim turn to submit a prompt...";
    }

    var submitBtn = document.querySelector(".composer-submit");
    if (submitBtn) {
      submitBtn.disabled = !isHolder;
    }
  }

  function upsertTurn(messagesEl, sessionId, turn, run, currentUserId) {
    var empty = messagesEl.querySelector("[data-empty-conversation]");
    if (empty) {
      empty.remove();
    }

    var isAgentNote = turn.kind === "agent_note";
    var turnAuthorId = (run && run.authorId) || turn.authorId || "";
    var turnAuthorLogin = (run && run.authorLogin) || turn.authorLogin || "member";
    var isAuthor = Boolean(currentUserId && turnAuthorId && currentUserId === turnAuthorId);

    var article = messagesEl.querySelector('[data-turn-id="' + CSS.escape(turn.id) + '"]');
    if (!article) {
      article = document.createElement("article");
      article.className = isAgentNote
        ? "message message--agent-note"
        : "message message--" + turn.role;
      article.setAttribute("data-turn-id", turn.id);
      article.setAttribute("data-turn-kind", isAgentNote ? "agent_note" : "message");
      if (turnAuthorId) {
        article.setAttribute("data-author-id", turnAuthorId);
      }
      if (turn.runId) {
        article.setAttribute("data-run-id", turn.runId);
      }

      var roleEl = document.createElement("div");
      if (isAgentNote) {
        roleEl.className = "message-role message-role--agent-note";
        var noteBadge = document.createElement("span");
        noteBadge.className = "agent-note-badge";
        noteBadge.textContent = "Agent note";
        roleEl.appendChild(noteBadge);
        roleEl.appendChild(document.createTextNode(" on behalf of "));
        var strongLogin = document.createElement("strong");
        strongLogin.textContent = "@" + turnAuthorLogin;
        roleEl.appendChild(strongLogin);
      } else {
        roleEl.className = "message-role";
        if (turn.role === "user") {
          roleEl.textContent = turnAuthorLogin + (isAuthor ? " (You)" : "");
        } else {
          roleEl.textContent = "Assistant · for " + turnAuthorLogin;
        }
      }
      article.appendChild(roleEl);

      var bodyEl = document.createElement("div");
      bodyEl.className = "message-body markdown-body";
      bodyEl.setAttribute("data-turn-content", turn.id);
      article.appendChild(bodyEl);

      if (!isAgentNote && turn.role === "assistant" && turn.runId) {
        var metaEl = document.createElement("div");
        metaEl.className = "run-meta";
        metaEl.setAttribute("data-run-meta", turn.runId);
        if (turnAuthorId) {
          metaEl.setAttribute("data-author-id", turnAuthorId);
        }
        metaEl.setAttribute("data-author-login", turnAuthorLogin);

        var rowEl = document.createElement("div");
        rowEl.className = "run-meta-row";

        var badgeEl = document.createElement("span");
        badgeEl.className = "status-pill status-pill--" + (run ? run.status : "queued");
        badgeEl.setAttribute("data-run-badge", turn.runId);
        badgeEl.textContent = run ? run.status : "queued";
        rowEl.appendChild(badgeEl);

        var controlsEl = document.createElement("div");
        controlsEl.className = "run-controls";
        controlsEl.setAttribute("data-run-controls", turn.runId);
        rowEl.appendChild(controlsEl);

        metaEl.appendChild(rowEl);
        metaEl.appendChild(
          createRunQuestionElement(sessionId, turn.runId, isAuthor, turnAuthorLogin),
        );

        var prWaitEl = document.createElement("div");
        prWaitEl.className = "run-pr-waiting";
        prWaitEl.setAttribute("data-run-pr-waiting", turn.runId);
        prWaitEl.textContent = "Waiting for pull request checks and review...";
        prWaitEl.hidden = true;
        metaEl.appendChild(prWaitEl);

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
      if (isAgentNote || turn.role === "assistant") {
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

    if (!isAgentNote && run) {
      updateRunStatus(
        messagesEl,
        sessionId,
        run.id,
        run.status,
        run.errorMessage,
        run.pendingQuestion,
        currentUserId,
        run.authorId,
        run.waitingReason,
        run.waitingMessage,
      );
    }
  }

  function showRunError(messagesEl, runId, message) {
    var errEl = messagesEl.querySelector('[data-run-error="' + CSS.escape(runId) + '"]');
    if (errEl) {
      errEl.textContent = message;
      errEl.hidden = false;
    }
  }

  function updateRunStatus(
    messagesEl,
    sessionId,
    runId,
    status,
    errorMessage,
    pendingQuestion,
    currentUserId,
    runAuthorId,
    waitingReason,
    waitingMessage,
  ) {
    var escapedId = CSS.escape(runId);
    var metaEl = messagesEl.querySelector('[data-run-meta="' + escapedId + '"]');
    var authorId = runAuthorId || (metaEl ? metaEl.getAttribute("data-author-id") : "") || "";
    var isAuthor = Boolean(currentUserId && authorId && currentUserId === authorId);

    var badge = messagesEl.querySelector('[data-run-badge="' + escapedId + '"]');
    if (badge) {
      badge.className = "status-pill status-pill--" + status;
      badge.textContent = status;
    }

    var controlsEl = messagesEl.querySelector('[data-run-controls="' + escapedId + '"]');
    if (controlsEl) {
      buildRunControls(controlsEl, sessionId, runId, status, isAuthor);
    }

    var questionEl = messagesEl.querySelector('[data-run-question="' + escapedId + '"]');
    var questionTextEl = messagesEl.querySelector('[data-run-question-text="' + escapedId + '"]');
    var isWaitingPr = status === "waiting" && waitingReason === "pr";
    if (questionEl) {
      if (status === "waiting" && !isWaitingPr && pendingQuestion && pendingQuestion.prompt) {
        if (questionTextEl) {
          questionTextEl.textContent = pendingQuestion.prompt;
        }
        questionEl.hidden = false;
      } else {
        if (questionTextEl) {
          questionTextEl.textContent = "";
        }
        questionEl.hidden = true;
      }
    }

    var prWaitEl = messagesEl.querySelector('[data-run-pr-waiting="' + escapedId + '"]');
    if (prWaitEl) {
      prWaitEl.textContent = typeof waitingMessage === "string"
        ? waitingMessage
        : "Waiting for pull request checks and review...";
      prWaitEl.hidden = !isWaitingPr;
    }

    var errEl = messagesEl.querySelector('[data-run-error="' + escapedId + '"]');
    if (errEl) {
      if ((status === "failed" || status === "blocked") && errorMessage) {
        errEl.textContent = errorMessage;
        errEl.hidden = false;
      } else if (status !== "failed" && status !== "blocked") {
        errEl.textContent = "";
        errEl.hidden = true;
      }
    }
    setHeaderStatus(status);
  }

  function computeWorstPrState(prs) {
    for (var i = 0; i < prs.length; i += 1) {
      if (prs[i].status === "ci_failed") {
        return { status: "ci_failed", color: "red" };
      }
    }
    for (var i = 0; i < prs.length; i += 1) {
      if (prs[i].status === "changes_requested") {
        return { status: "changes_requested", color: "red" };
      }
    }
    for (var i = 0; i < prs.length; i += 1) {
      if (prs[i].status === "open") {
        return { status: "open", color: "yellow" };
      }
    }
    for (var i = 0; i < prs.length; i += 1) {
      if (prs[i].status === "approved") {
        return { status: "approved", color: "green" };
      }
    }
    for (var i = 0; i < prs.length; i += 1) {
      if (prs[i].status === "merged") {
        return { status: "merged", color: "green" };
      }
    }
    return { status: "closed", color: "gray" };
  }

  function isSafeExternalHttpUrl(url) {
    if (typeof url !== "string") {
      return false;
    }
    var trimmed = url.trim().toLowerCase();
    return trimmed.indexOf("https://") === 0 || trimmed.indexOf("http://") === 0;
  }

  function renderPrDropdownDom(prs) {
    var dropdown = document.querySelector("[data-pr-dropdown]");
    if (!dropdown) {
      return;
    }
    dropdown.hidden = prs.length === 0;
    var labelEl = dropdown.querySelector("[data-pr-dropdown-label]");
    if (labelEl) {
      labelEl.textContent = "PRs (" + prs.length + ")";
    }
    var dotEl = dropdown.querySelector("[data-pr-worst-dot]");
    if (dotEl) {
      var worst = computeWorstPrState(prs);
      dotEl.className = "pr-dot pr-dot--" + worst.color;
      dotEl.setAttribute("data-pr-worst-state", worst.status);
      dotEl.setAttribute("data-pr-dot-color", worst.color);
    }
    var listEl = dropdown.querySelector("[data-pr-list]");
    if (!listEl) {
      return;
    }
    listEl.textContent = "";
    for (var i = 0; i < prs.length; i += 1) {
      var pr = prs[i];
      var li = document.createElement("li");
      li.className = "pr-item";
      li.setAttribute("data-pr-item", pr.intentId);
      li.setAttribute("data-pr-status", pr.status);

      var mainRow = document.createElement("div");
      mainRow.className = "pr-item-main";
      var refSpan = document.createElement("span");
      refSpan.className = "pr-item-ref";
      refSpan.textContent =
        pr.prNumber !== null && pr.prNumber !== undefined
          ? pr.repo + "#" + pr.prNumber
          : pr.repo + " (" + pr.branch + ")";
      mainRow.appendChild(refSpan);

      var badgeSpan = document.createElement("span");
      badgeSpan.className = "pr-badge pr-badge--" + pr.status;
      badgeSpan.setAttribute("data-pr-badge", pr.intentId);
      badgeSpan.textContent = pr.status;
      mainRow.appendChild(badgeSpan);
      li.appendChild(mainRow);

      var titleDiv = document.createElement("div");
      titleDiv.className = "pr-item-title";
      titleDiv.textContent = pr.title || "";
      li.appendChild(titleDiv);

      var prState =
        pr.prState ||
        (pr.status === "merged" ? "merged" : pr.status === "closed" ? "closed" : "open");
      var ciStatus =
        pr.ciStatus ||
        (pr.status === "ci_failed"
          ? "failing"
          : pr.status === "approved" || pr.status === "merged"
            ? "passing"
            : pr.status === "closed"
              ? "none"
              : "pending");
      var metaDiv = document.createElement("div");
      metaDiv.className = "pr-item-meta";
      var stateSpan = document.createElement("span");
      stateSpan.className = "pr-state-badge pr-state-badge--" + prState;
      stateSpan.setAttribute("data-pr-state", pr.intentId);
      stateSpan.textContent = prState;
      metaDiv.appendChild(stateSpan);
      var ciSpan = document.createElement("span");
      ciSpan.className = "pr-ci-badge pr-ci-badge--" + ciStatus;
      ciSpan.setAttribute("data-pr-ci", pr.intentId);
      ciSpan.textContent = "CI: " + ciStatus;
      metaDiv.appendChild(ciSpan);
      li.appendChild(metaDiv);

      var footerDiv = document.createElement("div");
      footerDiv.className = "pr-item-footer";
      var authorSpan = document.createElement("span");
      authorSpan.className = "pr-item-author";
      authorSpan.setAttribute("data-pr-author", pr.intentId);
      authorSpan.textContent = "by " + (pr.createdByLogin || pr.createdByGithubId || "");
      footerDiv.appendChild(authorSpan);

      if (pr.url && isSafeExternalHttpUrl(pr.url)) {
        var openLink = document.createElement("a");
        openLink.className = "btn btn-secondary btn-sm pr-open-link";
        openLink.href = pr.url;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        openLink.setAttribute("data-pr-link", pr.intentId);
        openLink.textContent = "Open";
        footerDiv.appendChild(openLink);
      }
      li.appendChild(footerDiv);
      listEl.appendChild(li);
    }
  }

  function encodeArtifactPath(virtualPath) {
    var segments = String(virtualPath || "").split("/");
    var encoded = [];
    for (var i = 0; i < segments.length; i += 1) {
      encoded.push(encodeURIComponent(segments[i]));
    }
    return encoded.join("/");
  }

  function buildArtifactTreeDom(sessionId, node, prefix, collapsed) {
    var ul = document.createElement("ul");
    ul.className = "file-tree-list";
    var encodedSession = encodeURIComponent(sessionId);

    var dirNames = Object.keys(node.dirs).sort();
    for (var d = 0; d < dirNames.length; d += 1) {
      var dirName = dirNames[d];
      var dirLi = document.createElement("li");
      dirLi.className = "file-tree-folder";
      var details = document.createElement("details");
      var directoryPath = (prefix || "") + dirName + "/";
      details.setAttribute("data-files-directory", directoryPath);
      details.open = !collapsed || !collapsed[directoryPath];
      var summary = document.createElement("summary");
      summary.className = "file-tree-dir-name";
      summary.textContent = dirName + "/";
      details.appendChild(summary);
      details.appendChild(buildArtifactTreeDom(sessionId, node.dirs[dirName], directoryPath, collapsed));
      dirLi.appendChild(details);
      ul.appendChild(dirLi);
    }

    var files = node.files.slice().sort(function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    for (var f = 0; f < files.length; f += 1) {
      var file = files[f];
      var fileLi = document.createElement("li");
      fileLi.className = "file-tree-item";
      var hoverTitle =
        "Run: " + file.runId + " · Author: " + file.authorLogin + " · Modified: " + file.modifiedAt;
      if (file.viewable) {
        var a = document.createElement("a");
        a.className = "file-tree-link";
        a.href = "/sessions/" + encodedSession + "/files/" + encodeArtifactPath(file.virtualPath);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.setAttribute("data-artifact-link", file.virtualPath);
        a.setAttribute("data-artifact-path", file.virtualPath);
        a.setAttribute("data-artifact-kind", file.kind);
        a.setAttribute("data-artifact-run", file.runId);
        a.setAttribute("data-artifact-author", file.authorLogin);
        a.setAttribute("data-artifact-mtime", file.modifiedAt);
        a.title = hoverTitle;
        a.textContent = file.name;
        fileLi.appendChild(a);
      } else {
        var span = document.createElement("span");
        span.className = "file-tree-unlinked";
        span.setAttribute("data-artifact-unlinked", file.virtualPath);
        span.setAttribute("data-artifact-path", file.virtualPath);
        span.setAttribute("data-artifact-kind", file.kind);
        span.setAttribute("data-artifact-run", file.runId);
        span.setAttribute("data-artifact-author", file.authorLogin);
        span.setAttribute("data-artifact-mtime", file.modifiedAt);
        span.title = hoverTitle;
        span.textContent = file.name;
        fileLi.appendChild(span);
      }
      ul.appendChild(fileLi);
    }

    return ul;
  }

  function renderFilesPanelDom(sessionId, artifacts) {
    var countEl = document.querySelector("[data-files-count]");
    if (countEl) {
      countEl.textContent = String(artifacts.length);
    }
    var bodyEl = document.querySelector("[data-files-panel-body]");
    if (!bodyEl) {
      return;
    }
    var collapsed = Object.create(null);
    var directories = bodyEl.querySelectorAll("[data-files-directory]");
    for (var d = 0; d < directories.length; d += 1) {
      if (!directories[d].open) {
        collapsed[directories[d].getAttribute("data-files-directory")] = true;
      }
    }
    bodyEl.textContent = "";
    if (!artifacts || artifacts.length === 0) {
      var emptyP = document.createElement("p");
      emptyP.className = "files-empty";
      emptyP.setAttribute("data-files-empty", "");
      emptyP.textContent = "No session artifacts yet.";
      bodyEl.appendChild(emptyP);
      return;
    }
    var root = { dirs: Object.create(null), files: [] };
    for (var i = 0; i < artifacts.length; i += 1) {
      var entry = artifacts[i];
      var segs = String(entry.virtualPath || "").split("/");
      var current = root;
      for (var s = 0; s < segs.length - 1; s += 1) {
        if (!current.dirs[segs[s]]) {
          current.dirs[segs[s]] = { dirs: Object.create(null), files: [] };
        }
        current = current.dirs[segs[s]];
      }
      current.files.push(entry);
    }
    var treeUl = buildArtifactTreeDom(sessionId, root, "", collapsed);
    treeUl.classList.add("file-tree-root");
    treeUl.setAttribute("data-files-tree", "");
    bodyEl.appendChild(treeUl);
  }

  var filesRefreshInFlight = false;
  var filesRefreshStopped = false;
  var filesRefreshTimer;
  var filesRefreshAbort;
  var filesFingerprint;

  function stopFilesRefresh() {
    filesRefreshStopped = true;
    clearInterval(filesRefreshTimer);
    if (filesRefreshAbort) {
      filesRefreshAbort.abort();
    }
  }

  function refreshFilesPanel(sessionId) {
    if (filesRefreshStopped || filesRefreshInFlight) {
      return;
    }
    filesRefreshInFlight = true;
    filesRefreshAbort = new AbortController();
    fetch("/sessions/" + encodeURIComponent(sessionId) + "/files", {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: filesRefreshAbort.signal,
    })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) {
          stopFilesRefresh();
        }
        if (!res.ok) {
          return null;
        }
        return res.json();
      })
      .then(function (data) {
        if (!filesRefreshStopped && data && Array.isArray(data.artifacts)) {
          var fingerprint = JSON.stringify(data.artifacts);
          if (fingerprint !== filesFingerprint) {
            renderFilesPanelDom(sessionId, data.artifacts);
            filesFingerprint = fingerprint;
          }
        }
      })
      .catch(function () {})
      .finally(function () {
        filesRefreshInFlight = false;
        filesRefreshAbort = null;
      });
  }

  function initFilesPanelToggle() {
    var panel = document.querySelector("[data-files-panel]");
    if (!panel) {
      return;
    }
    var toggles = document.querySelectorAll("[data-files-toggle]");
    var syncExpanded = function () {
      var expanded = !panel.hidden;
      for (var i = 0; i < toggles.length; i += 1) {
        toggles[i].setAttribute("aria-expanded", expanded ? "true" : "false");
      }
    };
    for (var i = 0; i < toggles.length; i += 1) {
      toggles[i].addEventListener("click", function () {
        panel.hidden = !panel.hidden;
        syncExpanded();
      });
    }
    syncExpanded();
    var messages = document.querySelector("[data-messages][data-session-id]");
    var sessionId = messages && messages.getAttribute("data-session-id");
    if (sessionId) {
      refreshFilesPanel(sessionId);
      // SDK files may appear without assistant deltas or lifecycle events.
      filesRefreshTimer = setInterval(function () { refreshFilesPanel(sessionId); }, 2000);
      window.addEventListener("pagehide", stopFilesRefresh);
      window.addEventListener("beforeunload", stopFilesRefresh);
    }
  }

  function initArtifactViewer() {
    var tabs = document.querySelectorAll("[data-viewer-tab]");
    if (tabs.length === 0) {
      return;
    }
    var panels = document.querySelectorAll("[data-viewer-panel]");
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].addEventListener("click", function (event) {
        var targetMode = event.currentTarget.getAttribute("data-viewer-tab");
        for (var j = 0; j < tabs.length; j += 1) {
          var isSelected = tabs[j].getAttribute("data-viewer-tab") === targetMode;
          tabs[j].setAttribute("aria-selected", isSelected ? "true" : "false");
          tabs[j].classList.toggle("is-active", isSelected);
        }
        for (var k = 0; k < panels.length; k += 1) {
          panels[k].hidden = panels[k].getAttribute("data-viewer-panel") !== targetMode;
        }
      });
    }
  }

  function initHomeStream() {
    var homeStreamEl = document.querySelector("[data-home-stream]");
    if (!homeStreamEl) {
      return;
    }
    var eventSource = new EventSource("/events");

    function updatePrMark(sessionId, pr) {
        if (!pr || !sessionId) {
          return;
        }
        var row = document.querySelector(
          '[data-session-row="' + CSS.escape(sessionId) + '"]',
        );
        if (!row) {
          return;
        }
        var marksContainer = row.querySelector("[data-session-pr-marks]");
        if (!marksContainer) {
          return;
        }
        var existing = marksContainer.querySelector(
          '[data-pr-mark="' + CSS.escape(pr.intentId) + '"]',
        );
        if (!existing) {
          existing = document.createElement("span");
          existing.setAttribute("data-pr-mark", pr.intentId);
          marksContainer.appendChild(existing);
        }
        existing.className = "pr-mark pr-mark--" + pr.status;
        existing.setAttribute("data-pr-status", pr.status);
        var label = pr.prNumber !== null && pr.prNumber !== undefined ? "#" + pr.prNumber : pr.branch;
        existing.textContent = label + " " + pr.status;
        existing.title =
          pr.repo +
          (pr.prNumber !== null && pr.prNumber !== undefined ? "#" + pr.prNumber : "") +
          ": " +
          (pr.title || "") +
          " (" +
          pr.status +
          ")";
    }

    eventSource.addEventListener("pr.updated", function (event) {
      try {
        var payload = JSON.parse(event.data);
        updatePrMark(payload.sessionId, payload.pullRequest);
      } catch (_) {}
    });

    eventSource.addEventListener("home.snapshot", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (!Array.isArray(payload.sessions)) {
          return;
        }
        for (var s = 0; s < payload.sessions.length; s += 1) {
          var session = payload.sessions[s];
          var row = document.querySelector('[data-session-row="' + CSS.escape(session.id) + '"]');
          var marks = row && row.querySelector("[data-session-pr-marks]");
          if (marks && Array.isArray(session.pullRequests)) {
            marks.textContent = "";
            for (var p = 0; p < session.pullRequests.length; p += 1) {
              updatePrMark(session.id, session.pullRequests[p]);
            }
          }
        }
      } catch (_) {}
    });

    eventSource.addEventListener("run.status", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (!payload.sessionId || !payload.status) {
          return;
        }
        var row = document.querySelector(
          '[data-session-row="' + CSS.escape(payload.sessionId) + '"]',
        );
        if (!row) {
          return;
        }
        var statusEl = row.querySelector("[data-session-row-status]");
        if (statusEl) {
          statusEl.className = "status-pill status-pill--" + payload.status;
          statusEl.textContent = payload.status;
        }
      } catch (_) {}
    });

    var closeStream = function () {
      eventSource.close();
    };
    window.addEventListener("beforeunload", closeStream);
    window.addEventListener("pagehide", closeStream);
  }

  function applySessionSnapshot(messagesEl, sessionId, snapshot, currentUserId) {
    if (!snapshot || typeof snapshot !== "object") {
      return;
    }
    if (snapshot.turnHolderId) {
      applyTurnHolder(messagesEl, snapshot.turnHolderId, snapshot.turnHolderLogin, currentUserId);
    }
    var runById = {};
    if (Array.isArray(snapshot.runs)) {
      for (var r = 0; r < snapshot.runs.length; r += 1) {
        runById[snapshot.runs[r].id] = snapshot.runs[r];
      }
    }
    if (Array.isArray(snapshot.turns)) {
      for (var t = 0; t < snapshot.turns.length; t += 1) {
        var turn = snapshot.turns[t];
        upsertTurn(messagesEl, sessionId, turn, turn.runId ? runById[turn.runId] : null, currentUserId);
      }
    }
    if (Array.isArray(snapshot.runs) && snapshot.runs.length > 0) {
      setHeaderStatus(snapshot.runs[snapshot.runs.length - 1].status);
    } else {
      setHeaderStatus("idle");
    }
    if (Array.isArray(snapshot.pullRequests)) {
      renderPrDropdownDom(snapshot.pullRequests);
    }
  }

  function initSessionStream() {
    var messagesEl = document.querySelector("[data-messages][data-session-id]");
    if (!messagesEl) {
      return;
    }
    var sessionId = messagesEl.getAttribute("data-session-id");
    var currentUserId = messagesEl.getAttribute("data-current-user-id") || "";
    if (!sessionId) {
      return;
    }

    // Track latest SSE sequence per run to prevent stale action fetch responses from overwriting newer state (M-11 race).
    var lastSeenSseSeq = 0;
    var lastRunSseSeq = {};

    // Maintain live PR list seeded from initial DOM items.
    var prList = [];
    var prByIntent = {};
    var initialPrNodes = document.querySelectorAll("[data-pr-item]");
    for (var i = 0; i < initialPrNodes.length; i += 1) {
      var node = initialPrNodes[i];
      var intentId = node.getAttribute("data-pr-item");
      var refText = (node.querySelector(".pr-item-ref") || {}).textContent || "";
      var hashIdx = refText.indexOf("#");
      var repoPart = hashIdx >= 0 ? refText.slice(0, hashIdx) : refText;
      var numPart = hashIdx >= 0 ? Number(refText.slice(hashIdx + 1)) : null;
      var linkEl = node.querySelector("[data-pr-link]");
      var authorText = ((node.querySelector(".pr-item-author") || {}).textContent || "").replace(/^by\s+/, "");
      var stateText = (node.querySelector("[data-pr-state]") || {}).textContent || "";
      var ciText = ((node.querySelector("[data-pr-ci]") || {}).textContent || "").replace(/^CI:\s*/i, "");
      if (intentId) {
        var seededPr = {
          intentId: intentId,
          repo: repoPart,
          branch: "",
          prNumber: Number.isFinite(numPart) ? numPart : null,
          url: linkEl ? linkEl.getAttribute("href") : null,
          title: (node.querySelector(".pr-item-title") || {}).textContent || "",
          status: node.getAttribute("data-pr-status") || "open",
          prState: stateText || undefined,
          ciStatus: ciText || undefined,
          createdByGithubId: authorText,
          createdByLogin: authorText,
        };
        prByIntent[intentId] = seededPr;
        prList.push(seededPr);
      }
    }

    function upsertPr(pr) {
      if (!pr || !pr.intentId) {
        return;
      }
      if (prByIntent[pr.intentId]) {
        for (var idx = 0; idx < prList.length; idx += 1) {
          if (prList[idx].intentId === pr.intentId) {
            prList[idx] = pr;
            break;
          }
        }
      } else {
        prList.push(pr);
      }
      prByIntent[pr.intentId] = pr;
      renderPrDropdownDom(prList);
    }

    var eventSource = new EventSource("/sessions/" + encodeURIComponent(sessionId) + "/events");

    eventSource.addEventListener("session.snapshot", function (event) {
      try {
        var payload = JSON.parse(event.data);
        var snap = payload.snapshot || payload;
        if (typeof payload.seq === "number" && payload.seq > lastSeenSseSeq) {
          lastSeenSseSeq = payload.seq;
        }
        applySessionSnapshot(messagesEl, sessionId, snap, currentUserId);
        if (snap && Array.isArray(snap.pullRequests)) {
          prList = snap.pullRequests.slice();
          prByIntent = {};
          for (var p = 0; p < prList.length; p += 1) {
            prByIntent[prList[p].intentId] = prList[p];
          }
        }
        refreshFilesPanel(sessionId);
      } catch (_) {}
    });

    eventSource.addEventListener("pr.updated", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (typeof payload.seq === "number" && payload.seq > lastSeenSseSeq) {
          lastSeenSseSeq = payload.seq;
        }
        if (payload.pullRequest) {
          upsertPr(payload.pullRequest);
        }
      } catch (_) {}
    });

    eventSource.addEventListener("turn.claimed", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (typeof payload.seq === "number" && payload.seq > lastSeenSseSeq) {
          lastSeenSseSeq = payload.seq;
        }
        applyTurnHolder(messagesEl, payload.turnHolderId, payload.turnHolderLogin, currentUserId);
      } catch (_) {}
    });

    eventSource.addEventListener("run.queued", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (typeof payload.seq === "number" && payload.seq > lastSeenSseSeq) {
          lastSeenSseSeq = payload.seq;
        }
        if (payload.runId) {
          lastRunSseSeq[payload.runId] = lastSeenSseSeq;
        }
        if (payload.userTurn) {
          upsertTurn(messagesEl, sessionId, payload.userTurn, payload.run, currentUserId);
        }
        if (payload.assistantTurn) {
          upsertTurn(messagesEl, sessionId, payload.assistantTurn, payload.run, currentUserId);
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

    eventSource.addEventListener("agent.note", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (payload.turn) {
          upsertTurn(messagesEl, sessionId, payload.turn, null, currentUserId);
        }
      } catch (_) {}
    });

    eventSource.addEventListener("run.status", function (event) {
      try {
        var payload = JSON.parse(event.data);
        if (typeof payload.seq === "number" && payload.seq > lastSeenSseSeq) {
          lastSeenSseSeq = payload.seq;
        }
        if (payload.runId) {
          lastRunSseSeq[payload.runId] = lastSeenSseSeq;
        }
        var run = payload.run || {};
        updateRunStatus(
          messagesEl,
          sessionId,
          payload.runId,
          payload.status,
          payload.errorMessage !== undefined ? payload.errorMessage : run.errorMessage,
          payload.pendingQuestion !== undefined ? payload.pendingQuestion : run.pendingQuestion,
          currentUserId,
          run.authorId,
          run.waitingReason,
          run.waitingMessage,
        );
        if (
          payload.status === "finished" ||
          payload.status === "waiting" ||
          payload.status === "blocked"
        ) {
          refreshFilesPanel(sessionId);
        }
      } catch (_) {}
    });

    var closeStream = function () {
      eventSource.close();
    };
    window.addEventListener("beforeunload", closeStream);
    window.addEventListener("pagehide", closeStream);

    // Handle Claim turn form submission via fetch
    var claimTurnForm = document.querySelector("[data-claim-turn-form]");
    if (claimTurnForm) {
      claimTurnForm.addEventListener("submit", function (event) {
        event.preventDefault();
        fetch(claimTurnForm.action, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({}),
        })
          .then(function (res) {
            return res.json().then(function (body) {
              return { status: res.status, body: body };
            });
          })
          .then(function (result) {
            if (result.status < 400 && result.body && result.body.session) {
              applyTurnHolder(
                messagesEl,
                result.body.session.turnHolderId,
                result.body.session.turnHolderLogin,
                currentUserId,
              );
            }
          })
          .catch(function () {});
      });
    }

    // Delegate Stop / Resume / Answer form submissions
    messagesEl.addEventListener("submit", function (event) {
      var target = event.target;
      if (!target || typeof target.getAttribute !== "function") {
        return;
      }
      var action = target.getAttribute("data-run-action");
      var runId = target.getAttribute("data-run-id");
      if (!action || !runId) {
        return;
      }
      event.preventDefault();

      var payloadBody = {};
      var answerInput = null;
      if (action === "answer") {
        answerInput = target.querySelector("[data-answer-input]");
        payloadBody = { answer: answerInput ? answerInput.value : "" };
      }

      var seqBeforeAction = lastSeenSseSeq;

      fetch(target.action, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payloadBody),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            return { status: res.status, body: body };
          });
        })
        .then(function (result) {
          if (result.status >= 400) {
            showRunError(
              messagesEl,
              runId,
              (result.body && result.body.error) || "Action could not be completed.",
            );
            return;
          }
          if (answerInput) {
            answerInput.value = "";
          }
          if (result.body && result.body.run) {
            // Do not overwrite newer SSE state delivered while fetch was in flight.
            if ((lastRunSseSeq[runId] || 0) > seqBeforeAction) {
              return;
            }
            var updated = result.body.run;
            updateRunStatus(
              messagesEl,
              sessionId,
              updated.id,
              updated.status,
              updated.errorMessage,
              updated.pendingQuestion,
              currentUserId,
              updated.authorId,
              updated.waitingReason,
              updated.waitingMessage,
            );
          }
        })
        .catch(function () {
          showRunError(messagesEl, runId, "Unable to reach the server.");
        });
    });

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
              errorEl.textContent = "Unable to reach the server.";
              errorEl.hidden = false;
            }
            if (input.value === "" && promptValue.trim().length > 0) {
              input.value = promptValue;
            }
          });
      });
    }
  }

  function initDeviceLogin() {
    var container = document.querySelector("[data-device-login]");
    if (!container) {
      return;
    }
    var startBtn = container.querySelector("[data-device-start]");
    var panel = container.querySelector("[data-device-panel]");
    var codeEl = container.querySelector("[data-device-user-code]");
    var copyBtn = container.querySelector("[data-device-copy-code]");
    var verifyLink = container.querySelector("[data-device-verify-link]");
    var statusEl = container.querySelector("[data-device-status]");
    var errorEl = container.querySelector("[data-device-error]");
    if (!startBtn || !panel) {
      return;
    }

    var pollTimer = null;
    var activeFlowId = null;

    function stopPolling() {
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      activeFlowId = null;
    }

    window.addEventListener("beforeunload", stopPolling);
    window.addEventListener("pagehide", stopPolling);

    if (copyBtn && codeEl) {
      copyBtn.addEventListener("click", function () {
        var code = codeEl.textContent || "";
        if (!code) {
          return;
        }
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard
            .writeText(code)
            .then(function () {
              copyBtn.textContent = "Copied";
              setTimeout(function () {
                copyBtn.textContent = "Copy code";
              }, 1500);
            })
            .catch(function () {});
        }
      });
    }

    function schedulePoll(flowId, intervalSeconds) {
      var delayMs = Math.max(1, Number(intervalSeconds) || 5) * 1000;
      pollTimer = setTimeout(function () {
        if (activeFlowId !== flowId) {
          return;
        }
        fetch("/auth/device/poll", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ flowId: flowId }),
        })
          .then(function (res) {
            return res.json().then(function (body) {
              return { status: res.status, body: body };
            });
          })
          .then(function (result) {
            if (activeFlowId !== flowId) {
              return;
            }
            var body = result.body || {};
            if (body.status === "authorized") {
              stopPolling();
              if (statusEl) {
                statusEl.textContent = "Authorized. Redirecting...";
              }
              window.location.assign(body.redirectTo || "/");
              return;
            }
            if (body.status === "not_admitted" || result.status === 403) {
              stopPolling();
              panel.hidden = true;
              startBtn.disabled = false;
              if (errorEl) {
                errorEl.textContent = "not admitted";
                errorEl.hidden = false;
              }
              return;
            }
            if (body.status === "expired") {
              stopPolling();
              startBtn.disabled = false;
              if (statusEl) {
                statusEl.textContent = "Code expired. Click Sign in with GitHub to try again.";
              }
              return;
            }
            if (body.status === "denied") {
              stopPolling();
              startBtn.disabled = false;
              if (statusEl) {
                statusEl.textContent = "Authorization was denied. Click Sign in with GitHub to try again.";
              }
              return;
            }
            if (body.status === "pending" || body.status === "slow_down") {
              schedulePoll(flowId, body.interval || intervalSeconds);
              return;
            }
            stopPolling();
            startBtn.disabled = false;
            if (errorEl) {
              errorEl.textContent = body.error || "Sign-in failed. Please try again.";
              errorEl.hidden = false;
            }
          })
          .catch(function () {
            if (activeFlowId === flowId) {
              schedulePoll(flowId, Math.max(5, Number(intervalSeconds) || 5));
            }
          });
      }, delayMs);
    }

    startBtn.addEventListener("click", function () {
      stopPolling();
      startBtn.disabled = true;
      if (errorEl) {
        errorEl.textContent = "";
        errorEl.hidden = true;
      }
      fetch("/auth/device/start", {
        method: "POST",
        headers: {
          Accept: "application/json",
        },
      })
        .then(function (res) {
          return res.json().then(function (body) {
            return { status: res.status, body: body };
          });
        })
        .then(function (result) {
          var body = result.body || {};
          if (result.status >= 400 || !body.flowId) {
            startBtn.disabled = false;
            if (errorEl) {
              errorEl.textContent = body.error || "Unable to start GitHub sign-in.";
              errorEl.hidden = false;
            }
            return;
          }
          activeFlowId = body.flowId;
          if (codeEl) {
            codeEl.textContent = body.userCode || "";
          }
          if (verifyLink && body.verificationUri && isSafeExternalHttpUrl(body.verificationUri)) {
            verifyLink.href = body.verificationUri;
            verifyLink.textContent = "Open " + body.verificationUri;
          }
          if (statusEl) {
            statusEl.textContent = "Waiting for GitHub authorization...";
          }
          panel.hidden = false;
          schedulePoll(body.flowId, body.interval || 5);
        })
        .catch(function () {
          startBtn.disabled = false;
          if (errorEl) {
            errorEl.textContent = "Unable to reach the server.";
            errorEl.hidden = false;
          }
        });
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    initTheme();
    initSidebar();
    initDeviceLogin();
    initFilesPanelToggle();
    initArtifactViewer();
    initHomeStream();
    initSessionStream();
  });
})();
