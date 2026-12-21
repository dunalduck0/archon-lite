const field = id => document.getElementById(id);
let timer;
let revision = 0;
let displayedCode;
let copyAttempt = 0;
let accessAttempt;
const accessButton = field('copilot-access');
const detail = /^\/sessions\/([A-Za-z0-9_-]{24})$/.exec(location.pathname);
const artifactOpen = field('list-artifacts');
const artifactPanel = field('session-artifacts');
const artifactStatus = field('artifact-status');
const artifactResults = field('artifact-results');
const artifactNext = field('next-artifacts');
const artifactPreview = field('artifact-preview');
let artifactAttempt;
let artifactCursor;
const claimPanel = field('session-claim');
const claimButton = field('claim-session');
const holderButton = field('read-holder');
const claimLifetime = new AbortController();
let holderPending = false;
let viewerActor;
let currentHolder;
const pendingPath = detail && `/api/sessions/${detail[1]}/pending-requests`;
const pendingPanel = field('pending-requests');
const pendingContent = field('pending-content');
const recordPending = field('record-pending');
const checkPending = field('check-pending');
const pendingNotice = field('pending-notice');
const checkRequestStatus = field('check-request-status');
const requestControlNotice = field('request-control-notice');
const pendingLifetime = new AbortController();
let pendingDraft;
let pendingAction = false;
let pendingRead = 0;
let requestControl;
let requestControlBusy = false;
let rowButtons = [];
const searchForm = field('session-search');
const searchQuery = field('search-query');
const searchStatus = field('search-status');
const searchResults = field('search-results');
let searchAttempt;
const sessionQueryOpen = field('open-session-query');
const sessionQueryPanel = field('session-query');
const sessionQueryFilter = field('session-holder-filter');
const sessionQueryStatus = field('session-query-status');
const sessionQueryResults = field('session-query-results');
let sessionQueryAttempt;
const memoryPanel = field('workspace-memory');
const memoryOpen = field('open-memory');
const memoryResults = field('memory-results');
const memoryStatus = field('memory-status');
const memoryAuthor = field('memory-author');
const memoryText = field('memory-text');
const memoryFilter = field('memory-filter');
const memoryCreate = field('memory-create');
const memoryEdit = field('memory-edit');
const memoryTitle = field('memory-title');
const memoryBody = field('memory-body');
const memoryCheck = field('memory-check');
let memoryAttempt;
let memoryTarget;
let memorySave;
const metadataButton = field('repository-metadata');
const metadataResult = field('metadata-result');
const metadataLifetime = new AbortController();
const metadataOutcomes = new Set([
  'Matching metadata visible', 'Matching metadata visible; GitHub reports pull permission', 'Not verified', 'Unavailable',
]);
const prForm = field('pr-observation');
const prNumber = field('pr-number');
const prButton = field('check-pr');
const prResult = field('pr-result');
const prLink = field('pr-link');
const prLifetime = new AbortController();
const prStatuses = new Set(['Open', 'Closed', 'Merged']);
const validationPath = detail && `/api/sessions/${detail[1]}/copilot-validation`;
const validationLifetime = new AbortController();
let submission;
const post = { method: 'POST' };
const messages = {
  denied: 'Not admitted.',
  expired: 'Sign-in expired. Start again.',
  idle: 'No active sign-in.',
  identity_unavailable: 'GitHub sign-in is unavailable. Try again.',
  sign_in_limit: 'Sign-in limit reached. Try again later.',
  storage_unavailable: 'Workspace storage is unavailable. Try again.',
};

async function request(path, options) {
  const response = await fetch(path, { ...options, redirect: 'error', cache: 'no-store' });
  return { status: response.status, body: await response.json() };
}

function message(value) {
  field('status').textContent = value;
}

function clearCode() {
  displayedCode = undefined;
  field('device').hidden = true;
  field('code').textContent = '';
  field('copy-code').disabled = true;
  field('copy-status').textContent = '';
}

async function copyCode() {
  const current = displayedCode;
  if (!current || field('device').hidden || current.generation !== revision) return;
  const copy = ++copyAttempt;
  let notice = 'Could not copy. Select and copy the code manually.';
  try {
    await navigator.clipboard.writeText(current.value);
    notice = 'Code copied.';
  } catch {
    // The displayed user code is still selectable when copying is unavailable.
  }
  if (displayedCode === current && current.generation === revision && copy === copyAttempt) {
    field('copy-status').textContent = notice;
  }
}

field('copy-code').addEventListener('click', () => void copyCode());

function pending(active) {
  field('device').hidden = !active;
  if (!active) clearCode();
  field('start').disabled = active;
  field('recover').disabled = active;
}

async function load() {
  const generation = revision;
  const response = await request(detail ? `/api/sessions/${detail[1]}` : '/api/sessions');
  if (revision !== generation) return;
  if (response.status === 401) {
    field('sign-in').hidden = false;
    return;
  }
  if (response.status !== 200) {
    field('sign-in').hidden = false;
    message(messages[response.body.error?.code] ?? 'Workspace unavailable.');
    return;
  }
  const { viewer, data } = response.body;
  viewerActor = viewer;
  field('sign-in').hidden = true;
  field('workspace').hidden = false;
  field('workspace-account').hidden = false;
  field('viewer').textContent = `Signed in as ${viewer}`;
  if (detail) {
    field('title').textContent = data.title;
    artifactOpen.hidden = false;
    if (!claimLifetime.signal.aborted) {
      pendingPanel.hidden = false;
      showHolder(data.claimant);
      claimPanel.hidden = false;
      void refreshPending();
    }
    for (const turn of data.turns) {
      const item = document.createElement('li');
      item.textContent = `${turn.author}: ${turn.prompt}\n${turn.reply ?? ''}`;
      field('turns').append(item);
    }
    accessButton.hidden = false;
    metadataButton.hidden = false;
    if (!prLifetime.signal.aborted) prForm.hidden = false;
    field('validation').hidden = false;
  } else {
    searchForm.hidden = false;
    sessionQueryOpen.hidden = false;
    memoryOpen.hidden = false;
    for (const session of data) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `/sessions/${session.id}`;
      link.textContent = session.title;
      item.append(link);
      field('sessions').append(item);
    }
  }
}

function leave() {
  ++revision;
  clearTimeout(timer);
  clearCode();
  accessButton.hidden = true;
  accessAttempt?.abort();
  clearValidation();
  clearMetadata();
  clearSearch();
  closeSessionQuery();
  sessionQueryOpen.hidden = true;
  closeArtifacts();
  artifactOpen.hidden = true;
  clearMemory();
  memoryOpen.hidden = true;
  clearClaim();
}

function clearArtifactPreview() {
  artifactPreview.hidden = true;
  for (const id of ['artifact-title', 'artifact-author', 'artifact-body']) field(id).textContent = '';
}

function clearArtifactList() {
  artifactResults.textContent = '';
  artifactCursor = undefined;
  artifactNext.hidden = true;
}

function closeArtifacts() {
  artifactAttempt?.abort();
  artifactAttempt = undefined;
  clearArtifactList();
  clearArtifactPreview();
  artifactStatus.textContent = '';
  artifactPanel.hidden = true;
}

async function openArtifacts(kind, selector) {
  if (!detail || artifactOpen.hidden || (kind === 'detail' && artifactPanel.hidden)) return;
  artifactAttempt?.abort();
  const attempt = artifactAttempt = new AbortController();
  artifactPanel.hidden = false;
  clearArtifactPreview();
  if (kind === 'list') clearArtifactList();
  artifactStatus.textContent = 'Reading artifacts…';
  const failed = message => {
    clearArtifactList();
    clearArtifactPreview();
    artifactStatus.textContent = message;
  };
  try {
    const { status, body } = await request(`/api/oauth/artifacts/${kind}`, {
      ...post, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: detail[1], ...selector }), signal: attempt.signal,
    });
    if (artifactAttempt !== attempt) return;
    if (status === 401 || status === 403) return failed('Artifact access denied.');
    if (status === 404 && body.error?.code === 'artifacts_missing') return failed('Artifact not found.');
    if (status !== 200) return failed('Artifacts unavailable.');
    if (kind === 'detail') {
      if (typeof body.title !== 'string' || typeof body.author !== 'string' || typeof body.body !== 'string') throw new Error();
      field('artifact-title').textContent = body.title;
      field('artifact-author').textContent = body.author;
      field('artifact-body').textContent = body.body;
      artifactPreview.hidden = false;
      artifactStatus.textContent = 'Artifact preview loaded.';
      return;
    }
    if (!Array.isArray(body.items) || body.items.length > 20 || (body.next !== null && typeof body.next !== 'string'))
      throw new Error();
    const items = body.items.map(({ id, title, author }) => {
      if (typeof id !== 'string' || typeof title !== 'string' || typeof author !== 'string') throw new Error();
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${title} — ${author} `;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Preview';
      button.addEventListener('click', () => void openArtifacts('detail', { id }));
      item.append(label, button);
      return item;
    });
    artifactResults.replaceChildren(...items);
    artifactCursor = body.next;
    artifactNext.hidden = !artifactCursor;
    artifactStatus.textContent = items.length ? 'Artifacts listed.' : 'No artifacts.';
  } catch {
    if (artifactAttempt === attempt) failed('Artifacts unavailable.');
  }
}

artifactOpen.addEventListener('click', () => void openArtifacts('list', { before: null }));
artifactNext.addEventListener('click', () => {
  if (artifactCursor && !artifactPanel.hidden) void openArtifacts('list', { before: artifactCursor });
});
field('close-artifacts').addEventListener('click', closeArtifacts);

function clearMemory() {
  memoryAttempt?.abort();
  memoryAttempt = undefined;
  memoryPanel.hidden = true;
  memoryAuthor.value = 'all';
  memoryText.value = '';
  clearMemoryEditor();
  memorySave = undefined;
  memoryCheck.hidden = true;
  memoryCreate.hidden = true;
  memoryFilter.hidden = true;
  memoryStatus.textContent = '';
  memoryResults.replaceChildren();
}

function clearMemoryEditor() {
  memoryTarget = undefined;
  memoryTitle.value = '';
  memoryBody.value = '';
  memoryEdit.hidden = true;
}

function openMemoryEditor(note) {
  if (detail || memoryPanel.hidden || memorySave) return;
  memoryAttempt?.abort();
  memoryTarget = note ? { id: note.id, prior: note.revision } : {};
  memoryTitle.value = note?.title ?? '';
  memoryBody.value = note?.body ?? '';
  memoryCreate.hidden = true;
  memoryFilter.hidden = true;
  memoryResults.replaceChildren();
  memoryStatus.textContent = note ? 'Revise current note.' : 'Create a note.';
  memoryEdit.hidden = false;
}

async function submitMemorySave(check) {
  const saved = memorySave;
  if (!saved || memoryPanel.hidden) return;
  memoryAttempt?.abort();
  const attempt = memoryAttempt = new AbortController();
  const current = () => memoryAttempt === attempt && !attempt.signal.aborted && !memoryPanel.hidden;
  const { operation, ...input } = saved;
  memoryCheck.hidden = true;
  memoryStatus.textContent = check ? 'Checking original save…' : 'Saving note…';
  try {
    const { status, body } = await request(`/api/oauth/memory/${check ? 'reconcile' : operation}`,
      { ...post, signal: attempt.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(check ? saved : input) });
    if (!current()) return;
    if (status === 401 || status === 403) {
      clearMemory();
      memoryOpen.hidden = false;
      return;
    }
    if (status === 200 && Number.isInteger(body.id) && body.id > 0 &&
        Number.isInteger(body.revision) && body.revision > 0) {
      memorySave = undefined;
      memoryStatus.textContent = check ? 'Original save confirmed.' : 'Note saved.';
      memoryResults.replaceChildren(memoryButton('Read saved note', () => void loadMemory('detail', { id: body.id })),
        memoryButton('Back to notes', applyMemoryFilters));
      return;
    }
    const code = body.error?.code;
    if ([400, 404, 409].includes(status)) {
      memorySave = undefined;
      if (code === 'memory_conflict' && operation === 'revise') {
        memoryStatus.textContent = 'Save conflicted. Review the current note before revising again.';
        memoryResults.replaceChildren(memoryButton('Review current note', () => void loadMemory('detail', { id: saved.id })));
      } else {
        memoryStatus.textContent = code === 'memory_not_confirmed' ? 'Original save not confirmed. Do not resend it.'
          : code === 'memory_mismatch' ? 'Original save does not match. Do not resend it.' : 'Note not saved.';
        memoryResults.replaceChildren(memoryButton('Back to notes', applyMemoryFilters));
      }
      return;
    }
  } catch {
    // Transport loss does not tell us whether the original save committed.
  }
  if (current()) {
    memoryStatus.textContent = 'Save not confirmed. Check my save; do not resend.';
    memoryCheck.hidden = false;
  }
}

function memoryButton(label, action) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

function renderMemoryNote(note) {
  const article = document.createElement('article');
  for (const [tag, text] of [
    ['h4', note.title],
    ['p', `Created by ${note.creator}; revision ${note.revision} saved by ${note.actor} at ${note.savedAt}`],
    ['pre', note.body],
  ]) {
    const node = document.createElement(tag);
    node.textContent = text;
    article.append(node);
  }
  return article;
}

async function loadMemory(kind, input) {
  if (detail || memoryPanel.hidden || memorySave) return;
  clearMemoryEditor();
  memoryCreate.hidden = true;
  memoryAttempt?.abort();
  const attempt = memoryAttempt = new AbortController();
  const current = () => memoryAttempt === attempt && !attempt.signal.aborted && !memoryPanel.hidden;
  memoryResults.replaceChildren();
  memoryStatus.textContent = 'Reading Memory…';
  try {
    const { status, body } = await request(`/api/oauth/memory/${kind}`, { ...post, signal: attempt.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    if (!current()) return;
    if (status === 401 || status === 403) {
      clearMemory();
      memoryOpen.hidden = false;
      return;
    }
    if (status === 404 && body.error?.code === 'memory_missing') {
      memoryStatus.textContent = 'Note not found.';
      return;
    }
    if (status !== 200) throw new Error('Memory refused');
    const result = document.createDocumentFragment();
    if (kind === 'detail') {
      result.append(renderMemoryNote(body.note), memoryButton('Read revision history', () =>
        void loadMemory('history', { id: input.id })));
      if (body.note.canEdit === true) result.append(memoryButton('Revise note', () => openMemoryEditor(body.note)));
    } else {
      for (const note of body.items) {
        const article = renderMemoryNote(note);
        if (kind === 'list') article.append(memoryButton('Read note', () => void loadMemory('detail', { id: note.id })));
        result.append(article);
      }
      if (body.next !== null) result.append(memoryButton('Next page', () =>
        void loadMemory(kind, { ...input, before: body.next })));
    }
    memoryResults.replaceChildren(result);
    memoryFilter.hidden = false;
    memoryCreate.hidden = false;
    memoryStatus.textContent = kind === 'detail' || body.items.length ? 'Memory read complete.'
      : kind === 'list' ? 'No notes.' : 'No revisions.';
  } catch {
    if (current()) {
      memoryResults.replaceChildren();
      memoryStatus.textContent = 'Memory unavailable.';
      memoryFilter.hidden = false;
    }
  }
}

function applyMemoryFilters() {
  const text = memoryText.value;
  void loadMemory('list', { author: memoryAuthor.value, ...(text === '' ? {} : { text }) });
}

memoryOpen.addEventListener('click', () => {
  if (memoryOpen.hidden || detail) return;
  memoryOpen.hidden = true;
  memoryPanel.hidden = false;
  memoryFilter.hidden = false;
  applyMemoryFilters();
});
field('close-memory').addEventListener('click', () => {
  clearMemory();
  memoryOpen.hidden = false;
});
memoryFilter.addEventListener('submit', event => {
  event.preventDefault();
  applyMemoryFilters();
});
function changeMemoryFilters() {
  if (memoryPanel.hidden || memoryFilter.hidden) return;
  memoryAttempt?.abort();
  memoryResults.replaceChildren();
  memoryStatus.textContent = 'Apply filters to read Memory.';
}
memoryAuthor.addEventListener('change', changeMemoryFilters);
memoryText.addEventListener('input', changeMemoryFilters);
memoryCreate.addEventListener('click', () => { if (!memoryCreate.hidden) openMemoryEditor(); });
field('memory-cancel-edit').addEventListener('click', () => {
  clearMemoryEditor();
  memoryFilter.hidden = false;
  memoryCreate.hidden = false;
  memoryStatus.textContent = '';
});
memoryEdit.addEventListener('submit', event => {
  event.preventDefault();
  if (memoryEdit.hidden || !memoryTarget || memorySave) return;
  memorySave = {
    operation: memoryTarget.id === undefined ? 'create' : 'revise', ...memoryTarget,
    requestId: crypto.randomUUID(), title: memoryTitle.value, body: memoryBody.value,
  };
  clearMemoryEditor();
  void submitMemorySave(false);
});
memoryCheck.addEventListener('click', () => { if (!memoryCheck.hidden) void submitMemorySave(true); });

function showHolder(claimant) {
  const known = typeof claimant === 'string' && /^github-[1-9]\d{0,15}$/.test(claimant) &&
    Number.isSafeInteger(Number(claimant.slice(7)));
  currentHolder = known ? claimant : undefined;
  syncPendingControls();
  field('session-holder').textContent = known ? `Current holder: ${claimant}` : 'Current holder: unknown';
  claimButton.disabled = !known;
  return known;
}

function clearClaim() {
  clearPR();
  claimLifetime.abort();
  clearPending();
  claimPanel.hidden = true;
  field('session-holder').textContent = '';
  field('claim-status').textContent = '';
}

async function checkHolder(claim) {
  const { signal } = claimLifetime;
  if (!detail || claimPanel.hidden || signal.aborted || holderPending || (claim && claimButton.disabled)) return;
  holderPending = true;
  holderButton.disabled = true;
  showHolder();
  const notice = field('claim-status');
  notice.textContent = claim ? 'Claiming…' : 'Checking current holder…';
  try {
    const path = `/api/sessions/${detail[1]}/${claim ? 'oauth-claim' : 'oauth-holder'}`;
    const { status, body } = await request(path, { ...(claim ? post : {}), signal });
    if (signal.aborted) return;
    if (status === 401 || status === 403) {
      clearClaim();
      message('Sign-in or Session access could not be verified. Current holder unknown.');
      return;
    }
    if (status === 200 && showHolder(body?.claimant)) {
      notice.textContent = '';
      void refreshPending();
      return;
    }
  } catch {
    // A lost response says nothing about the database; never issue a retry.
  } finally {
    holderPending = false;
    if (!signal.aborted) holderButton.disabled = false;
  }
  if (!signal.aborted) notice.textContent = claim
    ? 'Claim not confirmed. Check current holder; do not resend.'
    : 'Current holder could not be verified.';
}

claimButton.addEventListener('click', () => checkHolder(true));
holderButton.addEventListener('click', () => checkHolder(false));

const pendingVisible = () => pendingPath && !pendingPanel.hidden && !pendingLifetime.signal.aborted;
function syncPendingControls() {
  recordPending.disabled = !pendingVisible() || !currentHolder || currentHolder !== viewerActor ||
    pendingAction || !!pendingDraft;
  pendingContent.disabled = recordPending.disabled;
  checkPending.hidden = !pendingVisible() || !pendingDraft;
  checkPending.disabled = pendingAction;
  for (const button of rowButtons) button.disabled = !!requestControl;
  checkRequestStatus.hidden = !pendingVisible() || !requestControl;
  checkRequestStatus.disabled = requestControlBusy;
}

function clearPending() {
  pendingLifetime.abort();
  pendingPanel.hidden = true;
  pendingDraft = undefined;
  requestControl = undefined;
  rowButtons = [];
  requestControlNotice.textContent = '';
  pendingContent.value = '';
  for (const id of ['pending-notice', 'pending-summary', 'pending-list']) field(id).textContent = '';
  syncPendingControls();
}

function pendingDenied(status) {
  if (status !== 401 && status !== 403) return false;
  clearClaim();
  message('Reload to check your sign-in and Session access.');
  return true;
}

const controllableRequest = value => value === 'pending' || value === 'stopped';
const requestLabels = {
  pending: 'Pending — not dispatched',
  stopped: 'Stopped — not dispatched',
  claimed: 'Claimed for execution',
  send_unconfirmed: 'Send not confirmed — do not resend',
  complete: 'Completion confirmed',
  ambiguous: 'Outcome uncertain — do not resend',
  refused: 'Execution refused',
  blocked: 'Execution blocked — do not resend',
};
const requestState = value => typeof value === 'string' && Object.hasOwn(requestLabels, value);
const requestLabel = state => requestLabels[state];
const requestVersion = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) &&
  (value.length < 19 || value <= '9223372036854775807');
const requestIdValid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

async function refreshPending() {
  if (!pendingVisible()) return;
  const revision = ++pendingRead;
  const current = () => pendingVisible() && revision === pendingRead;
  const list = field('pending-list');
  const summary = field('pending-summary');
  list.textContent = '';
  rowButtons = [];
  summary.textContent = 'Checking pending requests…';
  try {
    const { status, body } = await request(pendingPath, { signal: pendingLifetime.signal });
    if (!current() || pendingDenied(status)) return;
    if (status !== 200 || !Array.isArray(body?.requests) || body.requests.length > 20 ||
        !body.requests.every(item => requestState(item?.status) &&
          /^github-[1-9]\d{0,15}$/.test(item.author) && typeof item.content === 'string' &&
          (item.author === viewerActor && controllableRequest(item.status) ? requestIdValid(item.requestId) && requestVersion(item.version) :
            item.requestId === undefined && item.version === undefined))) throw new Error();
    for (const row of body.requests) {
      const item = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = `${row.author}: ${row.content}`;
      const state = document.createElement('p');
      state.textContent = requestLabel(row.status);
      item.append(text, state);
      if (row.author === viewerActor && controllableRequest(row.status)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = row.status === 'pending' ? 'Stop' : 'Resume';
        button.addEventListener('click', () => {
          if (!current() || requestControl) return;
          requestControl = { requestId: row.requestId, version: row.version };
          return controlRequest(row.status === 'pending' ? 'stop' : 'resume');
        });
        rowButtons.push(button);
        item.append(button);
      }
      list.append(item);
    }
    syncPendingControls();
    summary.textContent = body.requests.length ? '' : 'No pending requests recorded.';
  } catch {
    if (current()) summary.textContent = 'Pending requests unavailable.';
  }
}

async function controlRequest(action) {
  if (!pendingVisible() || !requestControl || requestControlBusy) return;
  requestControlBusy = true;
  syncPendingControls();
  const checking = action === 'status';
  const { requestId, version } = requestControl;
  requestControlNotice.textContent = checking ? 'Checking request status…' : 'Changing request status…';
  try {
    const { status, body } = await request(`${pendingPath}/${action}`, {
      ...post, signal: pendingLifetime.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(checking ? { requestId } : { requestId, version }),
    });
    if (!pendingVisible() || pendingDenied(status)) return;
    if (status === 200 && requestState(body?.status) &&
        (controllableRequest(body.status) ? requestVersion(body.version) : body.version === undefined) &&
        (checking || body.status === (action === 'stop' ? 'stopped' : 'pending'))) {
      requestControl = undefined;
      requestControlNotice.textContent = requestLabel(body.status);
      // Discard any older shared snapshot before exposing another explicit action.
      void refreshPending();
      return;
    }
  } catch {
    // Keep only the original row selector for protected readback, never replay.
  } finally {
    requestControlBusy = false;
    syncPendingControls();
  }
  if (pendingVisible()) requestControlNotice.textContent = checking
    ? 'Request status could not be verified.'
    : 'Change not confirmed. Check request status; do not resend.';
}

async function submitPending(reconcile) {
  if (!pendingVisible() || pendingAction || (reconcile ? !pendingDraft : recordPending.disabled)) return;
  if (!reconcile) {
    const content = pendingContent.value;
    if (!content || !content.isWellFormed() || content.includes('\0') || new TextEncoder().encode(content).length > 512) {
      pendingNotice.textContent = 'Enter 1–512 UTF-8 bytes of valid request text.';
      return;
    }
    pendingDraft = JSON.stringify({ requestId: crypto.randomUUID(), content });
  }
  pendingAction = true;
  syncPendingControls();
  pendingNotice.textContent = reconcile ? 'Checking this request…' : 'Recording request…';
  try {
    const { status, body } = await request(reconcile ? `${pendingPath}/reconcile` : pendingPath, {
      ...post, signal: pendingLifetime.signal, headers: { 'Content-Type': 'application/json' }, body: pendingDraft,
    });
    if (!pendingVisible() || pendingDenied(status)) return;
    if (status === (reconcile ? 200 : 201) && (reconcile ? requestState(body?.status) : body?.status === 'pending')) {
      pendingDraft = undefined;
      pendingContent.value = '';
      pendingNotice.textContent = controllableRequest(body.status) ? 'Pending request recorded.' : requestLabel(body.status);
      void refreshPending();
      return;
    }
    if (!reconcile && status === 400 && body?.error?.code === 'invalid_request') {
      pendingDraft = undefined;
      pendingNotice.textContent = 'Request text was refused.';
      return;
    }
    if (body?.error?.code === 'pending_not_holder') showHolder();
  } catch {
    // Keep the exact original payload in page memory. Never resend it.
  } finally {
    pendingAction = false;
    syncPendingControls();
  }
  if (pendingVisible()) pendingNotice.textContent = reconcile
    ? 'Pending request not confirmed. Do not resend.'
    : 'Pending request not confirmed. Check my pending request; do not resend.';
}

recordPending.addEventListener('click', () => submitPending(false));
checkPending.addEventListener('click', () => submitPending(true));
checkRequestStatus.addEventListener('click', () => controlRequest('status'));
field('refresh-pending').addEventListener('click', () => refreshPending());

function resetSessionQuery() {
  sessionQueryAttempt?.abort();
  sessionQueryAttempt = undefined;
  sessionQueryResults.textContent = '';
  sessionQueryStatus.textContent = '';
}

function closeSessionQuery() {
  resetSessionQuery();
  sessionQueryFilter.value = 'all';
  sessionQueryPanel.hidden = true;
}

sessionQueryOpen.addEventListener('click', () => {
  if (!sessionQueryOpen.hidden) sessionQueryPanel.hidden = false;
});
field('close-session-query').addEventListener('click', closeSessionQuery);
sessionQueryFilter.addEventListener('change', resetSessionQuery);
field('session-query-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (sessionQueryPanel.hidden) return;
  resetSessionQuery();
  const holder = sessionQueryFilter.value;
  if (holder !== 'all' && holder !== 'me') return;
  const attempt = sessionQueryAttempt = new AbortController();
  sessionQueryStatus.textContent = 'Reading Sessions…';
  try {
    const { status, body } = await request('/api/oauth/sessions/query', {
      ...post, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ holder }), signal: attempt.signal,
    });
    if (sessionQueryAttempt !== attempt) return;
    if (status === 401 || status === 403) {
      sessionQueryStatus.textContent = 'Session filter denied.';
      return;
    }
    const results = body?.results;
    if (status !== 200 || !Array.isArray(results) || results.length > 32 || !results.every(item =>
      typeof item?.title === 'string' && item.title.trim() && Array.from(item.title).length <= 120 &&
      typeof item.href === 'string' && item.href.length === 34 && /^\/sessions\/[A-Za-z0-9_-]{24}$/.test(item.href)))
      throw new Error('Session filter unavailable');
    for (const { href, title } of results) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = href;
      link.textContent = title;
      item.append(link);
      sessionQueryResults.append(item);
    }
    sessionQueryStatus.textContent = results.length ? 'Session filter applied.' : 'No Sessions match.';
  } catch {
    if (sessionQueryAttempt === attempt) {
      sessionQueryResults.textContent = '';
      sessionQueryStatus.textContent = 'Session filter unavailable.';
    }
  }
});

function resetSearch() {
  searchAttempt?.abort();
  searchAttempt = undefined;
  searchResults.textContent = '';
  searchStatus.textContent = '';
}

function clearSearch() {
  resetSearch();
  searchQuery.value = '';
  searchForm.hidden = true;
}

searchQuery.addEventListener('input', resetSearch);
searchForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (searchForm.hidden) return;
  resetSearch();
  const body = searchQuery.value;
  if (!body.trim() || new TextEncoder().encode(body).length > 1024) {
    searchStatus.textContent = 'Enter nonempty search text up to 1024 UTF-8 bytes.';
    return;
  }
  const attempt = searchAttempt = new AbortController();
  searchStatus.textContent = 'Searching…';
  try {
    const result = await request('/api/sessions/search', {
      ...post, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body, signal: attempt.signal,
    });
    if (searchAttempt !== attempt) return;
    const hits = result.body?.results;
    if (result.status !== 200 || !Array.isArray(hits) || hits.length > 20 || !hits.every(hit =>
      typeof hit?.excerpt === 'string' && Array.from(hit.excerpt).length <= 160 &&
      typeof hit.href === 'string' && /^\/sessions\/[A-Za-z0-9_-]{24}$/.test(hit.href) && hit.href.length === 34)) {
      searchStatus.textContent = 'Search could not be completed.';
      return;
    }
    for (const { href, excerpt } of hits) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = href;
      link.textContent = excerpt;
      item.append(link);
      searchResults.append(item);
    }
    searchStatus.textContent = hits.length ? 'Search complete.' : 'No matches.';
  } catch {
    if (searchAttempt === attempt) searchStatus.textContent = 'Search could not be completed.';
  }
});

function clearMetadata() {
  metadataLifetime.abort();
  metadataButton.hidden = true;
  metadataResult.textContent = '';
}

metadataButton.addEventListener('click', async () => {
  const signal = metadataLifetime.signal;
  if (!detail || metadataButton.hidden || metadataButton.disabled || signal.aborted) return;
  metadataButton.disabled = true;
  metadataResult.textContent = '';
  try {
    const { status, body } = await request(`/api/sessions/${detail[1]}/repository-metadata`, { ...post, signal });
    if (signal.aborted) return;
    if (status === 401 || status === 403) {
      clearMetadata();
      clearClaim();
      message('Reload to check your sign-in and Session access.');
    } else if (status === 200 && metadataOutcomes.has(body.status)) {
      metadataResult.textContent = body.status;
    } else {
      message('Could not confirm the repository metadata check.');
    }
  } catch {
    if (!signal.aborted) message('Could not confirm the repository metadata check.');
  } finally {
    if (!signal.aborted) metadataButton.disabled = false;
  }
});

function clearPR(notice = '') {
  prLifetime.abort();
  prForm.hidden = true;
  prNumber.value = '';
  prResult.textContent = notice;
  prLink.textContent = '';
}

prForm.addEventListener('submit', async event => {
  event.preventDefault();
  const { signal } = prLifetime;
  if (!detail || prForm.hidden || prButton.disabled || signal.aborted) return;
  prResult.textContent = '';
  prLink.textContent = '';
  const number = Number(prNumber.value);
  if (!/^[1-9]\d{0,15}$/.test(prNumber.value) || String(number) !== prNumber.value ||
      !Number.isSafeInteger(number)) {
    prResult.textContent = 'Unavailable';
    return;
  }
  prButton.disabled = true;
  prNumber.disabled = true;
  try {
    const { status, body } = await request(`/api/sessions/${detail[1]}/pr-observation`, {
      ...post, signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number }),
    });
    if (signal.aborted) return;
    if (status === 401 || status === 403) {
      clearPR('Unavailable');
      return;
    }
    if (status !== 200 || !prStatuses.has(body?.status) || typeof body.url !== 'string' ||
        !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/pull\/[1-9]\d*$/.test(body.url) ||
        !body.url.endsWith(`/pull/${number}`)) {
      prResult.textContent = 'Unavailable';
      return;
    }
    const link = document.createElement('a');
    link.href = body.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.textContent = 'View pull request on GitHub';
    prLink.append(link);
    const checks = body.checks;
    const counts = checks && [checks.pending, checks.completedSuccess, checks.completedOther];
    prResult.textContent = body.status + (typeof checks?.sha === 'string' && /^[a-f0-9]{40}$/.test(checks.sha) &&
      counts.every(count => Number.isSafeInteger(count) && count >= 0) && counts.reduce((sum, count) => sum + count) <= 20
      ? ` — Partial check runs for observed head; head may have changed: ${checks.sha}; Pending: ${counts[0]}; Completed-success: ${counts[1]}; Completed-other: ${counts[2]}.`
      : '');
  } catch {
    if (!signal.aborted) prResult.textContent = 'Unavailable';
  } finally {
    if (!signal.aborted) {
      prButton.disabled = false;
      prNumber.disabled = false;
    }
  }
});

const validationLabels = {
  queued: 'Queued',
  send_unconfirmed: 'Send not yet confirmed',
  complete: 'Complete',
  failed: 'Failed',
  blocked: 'Blocked',
};
const validationVisible = () => validationPath && !field('validation').hidden && !validationLifetime.signal.aborted;
const knownStatus = value => typeof value?.status === 'string' && Object.hasOwn(validationLabels, value.status);

function clearValidation() {
  validationLifetime.abort();
  submission = undefined;
  field('validation').hidden = true;
  for (const id of ['validation-results', 'validation-submission', 'validation-summary']) field(id).textContent = '';
}

function validationDenied(status) {
  if (status !== 401 && status !== 403) return false;
  clearValidation();
  clearMetadata();
  clearClaim();
  message('Reload to check your sign-in and Session access.');
  return true;
}

async function refreshValidation() {
  const button = field('refresh-validation');
  if (!validationVisible() || button.disabled) return;
  const list = field('validation-results');
  const summary = field('validation-summary');
  button.disabled = true;
  list.textContent = '';
  summary.textContent = 'Checking validation status…';
  try {
    const { status, body } = await request(validationPath, { signal: validationLifetime.signal });
    if (!validationVisible() || validationDenied(status)) return;
    if (status !== 200 || !Array.isArray(body.validations) || !body.validations.every(knownStatus)) throw new Error();
    for (const { status } of body.validations) {
      const item = document.createElement('li');
      item.textContent = validationLabels[status];
      list.append(item);
    }
    summary.textContent = body.validations.length ? '' : 'No validations recorded.';
  } catch {
    if (validationVisible()) summary.textContent = 'Validation status unavailable.';
  } finally { button.disabled = false; }
}

async function sendValidation(reconcile) {
  const queue = field('queue-validation');
  const check = field('check-validation');
  if (!validationVisible() || check.disabled || (reconcile ? check.hidden || !submission : queue.disabled)) return;
  if (!reconcile) submission = JSON.stringify({ requestId: crypto.randomUUID(), content: 'copilot-validation-v1' });
  queue.disabled = true;
  check.disabled = true;
  const notice = field('validation-submission');
  notice.textContent = reconcile ? 'Checking this submission…' : 'Submitting validation…';
  let outcome = 'Submission not confirmed. Check this submission; do not send it again.';
  try {
    const { status, body } = await request(reconcile ? `${validationPath}/reconcile` : validationPath, {
      ...post, signal: validationLifetime.signal, headers: { 'Content-Type': 'application/json' }, body: submission,
    });
    if (!validationVisible() || validationDenied(status)) return;
    if (status === (reconcile ? 200 : 202) && knownStatus(body)) {
      submission = undefined;
      outcome = reconcile ? 'Original submission found.' : 'Validation accepted.';
      void refreshValidation();
    } else if (reconcile && status === 404) {
      outcome = 'No matching submission confirmed. Do not send it again.';
    } else if (status === 409) {
      outcome = 'Submission conflicts with the saved request. Do not send it again.';
    }
  } catch {
    // Transport failure never authorizes another POST to the submission route.
  } finally {
    if (validationVisible()) {
      notice.textContent = outcome;
      check.hidden = !submission;
      check.disabled = false;
      queue.disabled = !!submission;
    }
  }
}

field('queue-validation').addEventListener('click', () => void sendValidation(false));
field('check-validation').addEventListener('click', () => void sendValidation(true));
field('refresh-validation').addEventListener('click', () => void refreshValidation());

accessButton.addEventListener('click', async () => {
  if (!detail || accessButton.hidden || accessButton.disabled || accessAttempt) return;
  const generation = ++revision;
  const controller = new AbortController();
  accessAttempt = controller;
  accessButton.disabled = true;
  message('Testing Copilot access…');
  try {
    const result = await request(`/api/sessions/${detail[1]}/copilot-access`, { ...post, signal: controller.signal });
    if (revision !== generation) return;
    const code = result.body.error?.code;
    if (result.status === 200 && result.body.status === 'completed') {
      message('Copilot access confirmed.');
    } else if (result.status === 401 || code === 'access_denied') {
      accessButton.hidden = true;
      clearMetadata();
      clearClaim();
      message('Copilot access denied. Reload to check your sign-in and Session access.');
    } else if (code === 'access_busy') {
      message('A Copilot access test is already in progress.');
    } else {
      message('Copilot access is unavailable or could not be confirmed.');
    }
    accessButton.disabled = false;
  } catch {
    if (revision === generation) message('Could not confirm Copilot access. Reload before trying again.');
  } finally {
    accessAttempt = undefined;
  }
});

async function attempt(path, options, generation) {
  try {
    const { body } = await request(path, options);
    if (revision !== generation) return;
    if (body.status === 'signed_in') {
      clearCode();
      return location.replace(detail ? location.pathname : '/');
    }
    if (body.status === 'pending') {
      if (typeof body.code !== 'string' || !body.code) throw new Error();
      pending(true);
      if (displayedCode?.value !== body.code || displayedCode.generation !== generation) {
        displayedCode = { value: body.code, generation };
        field('code').textContent = body.code;
        field('copy-code').disabled = false;
        field('copy-status').textContent = '';
        void copyCode();
      }
      message('Waiting for GitHub authorization.');
      timer = setTimeout(() => void attempt('/auth/device/status', undefined, generation), 1500);
    } else {
      pending(false);
      message(messages[body.error?.code ?? body.status] ?? 'Sign-in did not finish.');
      if (body.status && body.status !== 'idle') await request('/auth/device/cancel', post);
    }
  } catch {
    if (revision !== generation) return;
    pending(false);
    message('Could not confirm sign-in. Reload before trying again.');
  }
}

for (const [id, action] of [['start', 'start'], ['recover', 'recover']]) {
  field(id).addEventListener('click', () => {
    field('start').disabled = true;
    field('recover').disabled = true;
    message('');
    void attempt(`/auth/device/${action}`, post, ++revision);
  });
}
field('cancel').addEventListener('click', async () => {
  clearTimeout(timer);
  ++revision;
  clearCode();
  try {
    if ((await request('/auth/device/cancel', post)).status !== 200) throw new Error();
    pending(false);
    message('Sign-in cancelled.');
  } catch {
    message('Could not confirm cancellation.');
  }
});
field('logout').addEventListener('click', async () => {
  leave();
  try {
    const result = await request('/api/logout', post);
    if (result.status !== 200) throw new Error();
    location.replace('/login');
  } catch {
    field('workspace').hidden = true;
    field('workspace-account').hidden = true;
    message('Could not confirm sign-out. Reload and try again.');
  }
});
addEventListener('pagehide', leave);
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void load().catch(() => message('Workspace unavailable. Reload to try again.'));
