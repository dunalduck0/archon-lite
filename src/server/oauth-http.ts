import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { Duplex } from 'node:stream';
import { decodeMemoryInput, isMemoryKind, maxMemoryEnvelope, maxMemoryListEnvelope, uuid } from '../conversation/note-store.ts';
import type { ArtifactRead } from '../conversation/oauth-artifact-store.ts';
import { type openOAuthWorkspaceReads, sessionIdPattern, type SessionHolder } from '../conversation/workspace-store.ts';
import { clearOAuthCookies, decodePendingControl, decodePendingInput, maxPendingEnvelope, newOAuthBrowser, oauthCookies,
  oauthSessionCookies, type oauthAdmission, type PendingAction } from './oauth-admission.ts';
import { fixedValidationContent, type createOAuthValidationStore } from './oauth-validation-store.ts';
import { positiveNumber } from './oauth-pr-observation.ts';

type Reads = Awaited<ReturnType<typeof openOAuthWorkspaceReads>>;
type Store = ReturnType<typeof createOAuthValidationStore>;
type Validation = Pick<Store, 'lookup' | 'status'> & {
  submit(input: Parameters<Store['lookup']>[0] & { generation: string }): ReturnType<Store['submit']>;
};
export const oauthOrigin = 'https://192.168.1.55:4434';
const authority = new URL(oauthOrigin);
const detail = /^\/(api\/)?sessions\/([A-Za-z0-9_-]{24})$/;
const copilotAccess = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/copilot-access$/;
const repositoryMetadata = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/repository-metadata$/;
const prObservation = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/pr-observation$/;
const maxPRBytes = 64;
const sessionClaim = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/(oauth-claim|oauth-holder)$/;
const pendingRequests = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/pending-requests(?:\/(reconcile|stop|resume|status))?$/;
const copilotValidation = /^\/api\/sessions\/([A-Za-z0-9_-]{24})\/copilot-validation(\/reconcile)?$/;
const maxValidationBytes = 256;
const searchPath = '/api/sessions/search';
const sessionQueryPath = '/api/oauth/sessions/query';
const maxSessionQueryBytes = 128;
const jsonString = String.raw`"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"`;
const space = String.raw`[ \t\r\n]*`;
const singleStringPair = new RegExp(String.raw`^${space}\{${space}(${jsonString})${space}:${space}(${jsonString})${space}\}${space}$`);
const artifactPath = /^\/api\/oauth\/artifacts\/(list|detail)$/;
const maxArtifactBytes = 256;
const artifactPair = String.raw`(${jsonString})${space}:${space}(${jsonString}|null)`;
const artifactEnvelope = new RegExp(String.raw`^${space}\{${space}${artifactPair}(?:${space},${space}${artifactPair})?${space}\}${space}$`);
const memoryPath = /^\/api\/oauth\/memory\/(list|detail|history|create|revise|reconcile)$/;
const maxSearchBytes = 1024;
const searchType = 'text/plain; charset=utf-8';
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function json(res: ServerResponse, status: number, body: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
const fail = (res: ServerResponse, status: number, code: string) => json(res, status, { error: { code } });

async function readBody(req: IncomingMessage, length: number) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk) || (size += chunk.length) > length) return;
    chunks.push(chunk);
  }
  if (size === length) return Buffer.concat(chunks, size);
}

async function searchInput(req: IncomingMessage, length: number) {
  const body = await readBody(req, length);
  if (!body) return;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    if (text.trim() && !text.includes('\0')) return text;
  } catch {
    // Malformed UTF-8 is not a literal query.
  }
}

export function decodeSessionHolder(bytes: Buffer): SessionHolder | undefined {
  if (bytes.length > maxSessionQueryBytes) return;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const pair = singleStringPair.exec(raw);
    if (!pair || JSON.parse(pair[1]) !== 'holder') return;
    const holder: unknown = JSON.parse(pair[2]);
    if (holder === 'all' || holder === 'me') return holder;
  } catch {
    // Keep malformed payload details private.
  }
}

export function decodeArtifactRead(kind: 'list' | 'detail', bytes: Buffer): ArtifactRead | undefined {
  if (bytes.length > maxArtifactBytes) return;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const match = artifactEnvelope.exec(raw);
    if (!match) return;
    const [, first, firstValue, second, secondValue] = match;
    const fields = new Map<string, unknown>([[JSON.parse(first), JSON.parse(firstValue)]]);
    if (second) {
      const key: string = JSON.parse(second);
      if (fields.has(key)) return;
      fields.set(key, JSON.parse(secondValue));
    }
    const sessionId = fields.get('sessionId');
    if (typeof sessionId !== 'string' || sessionId.length !== 24 || !sessionIdPattern.test(sessionId)) return;
    if (kind === 'list') {
      if (fields.size === 1) return { kind, sessionId, before: null };
      const before = fields.get('before');
      if (before === null || (typeof before === 'string' && before.length === 36 && uuid.test(before)))
        return { kind, sessionId, before };
    } else {
      const id = fields.get('id');
      if (typeof id === 'string' && id.length === 36 && uuid.test(id)) return { kind, sessionId, id };
    }
  } catch {
    // Keep malformed payload details private.
  }
}

async function validationInput(req: IncomingMessage, length: number) {
  const body = await readBody(req, length);
  if (!body) return;
  // Exactly two literal keys and ASCII strings; no escapes, duplicate keys,
  // selectors, or other JSON shapes. Compare content only; never execute it.
  const pair = String.raw`"(requestId|content)"[ \t\r\n]*:[ \t\r\n]*"([\x21\x23-\x5b\x5d-\x7e]{1,64})"`;
  const match = new RegExp(String.raw`^[ \t\r\n]*\{[ \t\r\n]*${pair}[ \t\r\n]*,[ \t\r\n]*${pair}[ \t\r\n]*\}[ \t\r\n]*$`)
    .exec(body.toString('utf8'));
  if (!match || match[1] === match[3]) return;
  const [requestId, content] = match[1] === 'requestId' ? [match[2], match[4]] : [match[4], match[2]];
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)) return;
  return { requestId, content };
}

export function decodePRNumber(body: Buffer) {
  if (body.length > maxPRBytes) return;
  const integer = /^[ \t\r\n]*\{[ \t\r\n]*"number"[ \t\r\n]*:[ \t\r\n]*([1-9]\d{0,15})[ \t\r\n]*\}[ \t\r\n]*$/
    .exec(body.toString('utf8'))?.[1];
  const number = Number(integer);
  if (positiveNumber(number)) return number;
}

export async function listenOAuth(reads: Reads, identity: ReturnType<typeof oauthAdmission>, cert: Buffer, key: Buffer,
  validation?: Validation) {
  const certificate = new X509Certificate(cert);
  if (!certificate.checkIP(authority.hostname) || !certificate.checkIssued(certificate) ||
      !certificate.verify(certificate.publicKey) || Date.now() < Date.parse(certificate.validFrom) ||
      Date.now() >= Date.parse(certificate.validTo)) throw new Error('Invalid OAuth TLS inputs');
  const [html, script, theme, stylesheet] = await Promise.all(['oauth.html', 'oauth.js', 'oauth-theme.js', 'oauth.css'].map(name =>
    readFile(new URL(`../web/${name}`, import.meta.url))));
  const assets = new Map([
    ['/oauth.js', { body: script, type: 'text/javascript' }],
    ['/oauth-theme.js', { body: theme, type: 'text/javascript' }],
    ['/oauth.css', { body: stylesheet, type: 'text/css' }],
  ]);
  async function route(req: IncomingMessage, res: ServerResponse) {
    const request = req.headersDistinct;
    const method = req.method;
    const path = req.url ?? '';
    const metadataId = method === 'POST' ? repositoryMetadata.exec(path)?.[1] : undefined;
    const prRoute = prObservation.exec(path.split('?', 1)[0]);
    const searchRoute = path.split('?', 1)[0] === searchPath;
    const sessionQueryRoute = path.split('?', 1)[0] === sessionQueryPath;
    const artifactRoute = artifactPath.exec(path.split('?', 1)[0]);
    const memoryRoute = memoryPath.exec(path.split('?', 1)[0]);
    const claimRoute = sessionClaim.exec(path.split('?', 1)[0]);
    const pendingRoute = pendingRequests.exec(path.split('?', 1)[0]);
    if (metadataId || prRoute || searchRoute || sessionQueryRoute || artifactRoute || memoryRoute || claimRoute || pendingRoute)
      res.setHeader('Cache-Control', 'private, no-store');
    const origins = request.origin ?? [];
    if (request.host?.length !== 1 || request.host[0] !== authority.host || origins.length > 1 ||
        (origins.length === 1 && origins[0] !== oauthOrigin) || (method === 'POST' && origins.length !== 1) ||
        Object.keys(request).some(name => name === 'forwarded' || name.startsWith('x-forwarded-'))) {
      return fail(res, 403, 'forbidden');
    }
    const queued = copilotValidation.exec(path);
    const queuedPost = queued && method === 'POST';
    const lengths = request['content-length'] ?? [];
    if (prRoute) {
      const [exact, id] = prRoute;
      if (method !== 'POST' || exact !== path || !sessionIdPattern.test(id)) return fail(res, 404, 'invalid_request');
      const length = Number(lengths[0]);
      if (request['transfer-encoding'] || request['content-encoding'] || lengths.length !== 1 ||
          !/^[1-9]\d?$/.test(lengths[0]) || length > maxPRBytes ||
          request['content-type']?.length !== 1 || request['content-type'][0] !== 'application/json')
        return fail(res, 400, 'invalid_request');
      const state = oauthCookies(request.cookie ?? []);
      if (!state?.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
      const { browser, session, recovery } = state;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const bytes = await readBody(req, length);
      if (res.destroyed) return;
      const number = bytes && decodePRNumber(bytes);
      if (!number) return fail(res, 400, 'invalid_request');
      const result = await identity.pullRequestObservation(browser, session, recovery, number,
        async actor => !!await reads.read(actor, id), abort.signal);
      if (res.destroyed) return;
      if (!result?.current()) return fail(res, 403, 'observation_denied');
      return json(res, 200, result.outcome);
    }
    if (sessionQueryRoute || artifactRoute) {
      if (method !== 'POST' || path !== (artifactRoute?.[0] ?? sessionQueryPath)) return fail(res, 404, 'invalid_request');
      const length = Number(lengths[0]);
      if (request['transfer-encoding'] || request['content-encoding'] || lengths.length !== 1 ||
          !/^[1-9]\d{0,2}$/.test(lengths[0]) || length > (artifactRoute ? maxArtifactBytes : maxSessionQueryBytes) ||
          request['content-type']?.length !== 1 || request['content-type'][0] !== 'application/json')
        return fail(res, 400, 'invalid_request');
      const state = oauthCookies(request.cookie ?? []);
      if (!state?.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
      const { browser, session, recovery } = state;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const timeout = AbortSignal.timeout(10_000);
      const signal = AbortSignal.any([abort.signal, timeout]);
      const deadline = performance.now() + 10_000;
      const domain = artifactRoute ? 'artifacts' : 'session_query';
      const denied = () => fail(res, 403, `${domain}_denied`);
      const unavailable = () => {
        if (!res.destroyed && !res.headersSent) {
          res.setHeader('Connection', 'close');
          fail(res, 503, `${domain}_unavailable`);
        }
      };
      const withinDeadline = () => {
        if (signal.aborted || performance.now() >= deadline) throw new Error('OAuth read ended');
      };
      timeout.addEventListener('abort', unavailable, { once: true });
      try {
        const body = await readBody(req, length);
        withinDeadline();
        if (!body) return fail(res, 400, 'invalid_request');
        const selector = artifactRoute
          ? decodeArtifactRead(artifactRoute[1] === 'list' ? 'list' : 'detail', body) : decodeSessionHolder(body);
        if (!selector) return fail(res, 400, 'invalid_request');
        const local = () => identity.memoryAuthority(browser, session, recovery, signal);
        const binding = local();
        if (!binding) return denied();
        const project = (authority: typeof binding, disclose: boolean) => typeof selector === 'string'
          ? reads.querySessions(authority, disclose ? null : selector, withinDeadline)
          : reads.artifacts(authority, selector, disclose, withinDeadline);
        const result = await project(binding, false);
        withinDeadline();
        if (!result?.value || !result.verified.current()) return denied();
        const { verified: before, value } = result;
        const latest = local();
        if (!latest || latest.actor !== before.actor || latest.generation !== before.generation) return denied();
        const disclosure = await project(latest, true);
        withinDeadline();
        if (!before.current() || disclosure?.value !== null || !disclosure.verified.current()) return denied();
        if (value === 'missing') return fail(res, 404, 'artifacts_missing');
        if (value === 'invalid') return fail(res, 400, 'invalid_request');
        const output = JSON.stringify(value);
        withinDeadline();
        if (!before.current() || !disclosure.verified.current()) return denied();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(output);
      } catch {
        return unavailable();
      } finally {
        timeout.removeEventListener('abort', unavailable);
      }
    }
    if (memoryRoute) {
      if (method !== 'POST' || path !== memoryRoute[0]) return fail(res, 404, 'invalid_request');
      const kind = memoryRoute[1];
      if (!isMemoryKind(kind)) return fail(res, 404, 'invalid_request');
      const save = kind === 'create' || kind === 'revise' || kind === 'reconcile';
      const length = Number(lengths[0]);
      if (request['transfer-encoding'] || request['content-encoding'] || lengths.length !== 1 ||
          !/^[1-9]\d{0,4}$/.test(lengths[0]) ||
          length > (save ? maxMemoryEnvelope : kind === 'list' ? maxMemoryListEnvelope : 256) ||
          request['content-type']?.length !== 1 || request['content-type'][0] !== 'application/json')
        return fail(res, 400, 'invalid_request');
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
      const deadline = performance.now() + 10_000;
      const withinDeadline = () => {
        if (signal.aborted || performance.now() >= deadline) throw new Error('Memory request expired');
      };
      try {
        const body = await readBody(req, length);
        withinDeadline();
        if (!body) return fail(res, 400, 'invalid_request');
        const operation = decodeMemoryInput(kind, body);
        if (!operation) return fail(res, 400, 'invalid_request');
        const state = oauthCookies(request.cookie ?? []);
        if (!state?.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
        const { browser, session, recovery } = state;
        const local = () => identity.memoryAuthority(browser, session, recovery, signal);
        withinDeadline();
        const bound = local();
        if (!bound) return fail(res, 403, 'memory_denied');
        const authorize = async (binding: typeof bound) => (await reads.memory(binding, null, withinDeadline))?.verified;
        let result;
        if (operation.kind === 'create' || operation.kind === 'revise') {
          const verified = await authorize(bound);
          withinDeadline();
          if (!verified?.current()) return fail(res, 403, 'memory_denied');
          result = { verified, value: await identity.saveMemory(browser, session, recovery, signal, operation) };
        } else {
          result = await reads.memory(bound, operation, withinDeadline);
        }
        withinDeadline();
        if (res.destroyed) return;
        if (!result || result.value === undefined || !result.verified.current()) return fail(res, 403, 'memory_denied');
        const { verified: before, value } = result;
        const latest = local();
        const after = latest && await authorize(latest);
        withinDeadline();
        if (res.destroyed) return;
        if (!before.current() || !after?.current() || before.actor !== after.actor ||
            before.generation !== after.generation) return fail(res, 403, 'memory_denied');
        if (value === 'conflict') return fail(res, 409, 'memory_conflict');
        if (value === 'mismatch') return fail(res, 409, 'memory_mismatch');
        if (value === 'not_confirmed') return fail(res, 404, 'memory_not_confirmed');
        if (value === 'note_limit' || value === 'revision_limit') return fail(res, 409, `memory_${value}`);
        if (value === null || value === 'missing') return fail(res, 404, 'memory_missing');
        const output = JSON.stringify(value);
        withinDeadline();
        if (!before.current() || !after.current()) return fail(res, 403, 'memory_denied');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(output);
      } catch {
        if (!res.destroyed) return fail(res, 503, 'memory_unavailable');
      }
      return;
    }
    if (pendingRoute) {
      const [exact, id, operation] = pendingRoute;
      if (exact !== path || (method !== 'POST' && (method !== 'GET' || operation)))
        return fail(res, 404, 'invalid_request');
      const length = Number(lengths[0]);
      if (request['transfer-encoding'] || request['content-encoding'] || (method === 'POST'
        ? lengths.length !== 1 || !/^[1-9]\d{0,3}$/.test(lengths[0]) || length > maxPendingEnvelope ||
          request['content-type']?.length !== 1 || request['content-type'][0] !== 'application/json'
        : lengths.length > 0 && lengths.join() !== '0')) return fail(res, 400, 'invalid_request');
      const state = oauthCookies(request.cookie ?? []);
      if (!state?.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
      let action: PendingAction = { kind: 'list' };
      if (method === 'POST') {
        const body = await readBody(req, length);
        if (res.destroyed) return;
        if (!body) return fail(res, 400, 'invalid_request');
        if (operation === 'stop' || operation === 'resume' || operation === 'status') {
          const control = decodePendingControl(body, operation);
          if (!control) return fail(res, 400, 'invalid_request');
          action = control;
        } else {
          const input = decodePendingInput(body);
          if (!input) return fail(res, 400, 'invalid_request');
          action = { kind: operation === 'reconcile' ? 'lookup' : 'submit', input };
        }
      }
      const result = await identity.pendingRequests(state.browser, state.session, state.recovery, id, signal, action);
      if (res.destroyed) return;
      if (!result?.current()) return fail(res, 403, 'pending_denied');
      const { value } = result;
      if (value === 'not_holder') return fail(res, 409, 'pending_not_holder');
      if (value === 'conflict') return fail(res, 409, 'request_conflict');
      if (value === 'missing') return fail(res, 404, 'request_unknown');
      return Array.isArray(value) ? json(res, 200, { requests: value }) :
        json(res, action.kind === 'submit' ? 201 : 200, typeof value === 'string' ? { status: value } : value);
    }
    if (searchRoute) {
      if (method !== 'POST' || path !== searchPath) return fail(res, 404, 'invalid_request');
      const length = Number(lengths[0]);
      if (request['transfer-encoding'] || request['content-encoding'] || lengths.length !== 1 ||
          !/^[1-9]\d{0,3}$/.test(lengths[0]) || length > maxSearchBytes ||
          request['content-type']?.length !== 1 || request['content-type'][0]?.toLowerCase() !== searchType)
        return fail(res, 400, 'invalid_request');
      const state = oauthCookies(request.cookie ?? []);
      if (!state?.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
      const { browser, session, recovery } = state;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
      const query = await searchInput(req, length);
      if (res.destroyed) return;
      if (!query) return fail(res, 400, 'invalid_request');
      const authorize = () => identity.authorizeSearch(browser, session, recovery, signal);
      const before = await authorize();
      if (res.destroyed) return;
      if (!before?.current()) return fail(res, 403, 'search_denied');
      const results = await reads.search(before.actor, query);
      if (res.destroyed) return;
      if (!results || !before.current()) return fail(res, 403, 'search_denied');
      const after = await authorize();
      if (res.destroyed) return;
      if (!before.current() || !after?.current()) return fail(res, 403, 'search_denied');
      return json(res, 200, { results });
    }
    const bytes = queuedPost ? Number(lengths[0]) : 0;
    if (request['transfer-encoding'] || request['content-encoding'] || (queuedPost
      ? lengths.length !== 1 || !/^[1-9]\d{0,2}$/.test(lengths[0]) || bytes > maxValidationBytes ||
        request['content-type']?.length !== 1 || request['content-type'][0] !== 'application/json'
      : lengths.length > 0 && lengths.join() !== '0')) return fail(res, 400, 'invalid_request');
    const state = oauthCookies(request.cookie ?? []);
    if (!state) return fail(res, 401, 'unauthorized');
    if (claimRoute) {
      const [exact, id, action] = claimRoute;
      const claiming = action === 'oauth-claim';
      if (exact !== path || !sessionIdPattern.test(id) || method !== (claiming ? 'POST' : 'GET'))
        return fail(res, 404, 'invalid_request');
      if (!state.browser || !state.session || !state.recovery) return fail(res, 401, 'unauthorized');
      const { browser, session, recovery } = state;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
      const deny = () => { if (!res.destroyed) fail(res, 403, 'claim_denied'); };
      if (res.destroyed) return;
      if (claiming && !await identity.claimSession(browser, session, recovery, id, signal)) return deny();
      if (res.destroyed) return;
      const authorize = () => identity.authorizeSearch(browser, session, recovery, signal);
      const before = await authorize();
      if (!before?.current()) return deny();
      const current = await reads.read(before.actor, id);
      if (!current || !before.current()) return deny();
      const after = await authorize();
      if (res.destroyed) return;
      const { claimant } = current;
      if (!before.current() || !after?.current() || !/^github-[1-9]\d{0,15}$/.test(claimant) ||
          !Number.isSafeInteger(Number(claimant.slice(7)))) return deny();
      return json(res, 200, { claimant });
    }
    const asset = method === 'GET' ? assets.get(path) : undefined;
    if (asset) {
      res.writeHead(200, { 'Content-Type': `${asset.type}; charset=utf-8` });
      return res.end(asset.body);
    }
    const match = detail.exec(path);
    const id = match?.[2];
    if (method === 'GET' && (path === '/' || path === '/login' || (id && !match?.[1] && sessionIdPattern.test(id)))) {
      if (!state.browser) res.setHeader('Set-Cookie', newOAuthBrowser());
      res.setHeader('Content-Security-Policy', `${headers['Content-Security-Policy']}; style-src 'self'`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (path === '/api/login' || path.startsWith('/auth/fixture/')) return fail(res, 404, 'invalid_request');
    if (!state.browser) return fail(res, 401, 'unauthorized');
    const browser = state.browser;
    if ((method === 'GET' && path === '/auth/device/status') || (method === 'POST' &&
        (path === '/auth/device/start' || path === '/auth/device/recover'))) {
      const result = path.endsWith('/status') ? identity.status(browser)
        : path.endsWith('/start') ? await identity.start(browser)
        : await identity.recover(browser, state.recovery);
      if (res.destroyed) return;
      if (result.status === 'signed_in') {
        res.setHeader('Set-Cookie', oauthSessionCookies(result));
        return json(res, 200, { status: result.status });
      }
      if (result.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
      if (result.status === 'limited') return fail(res, 429, 'sign_in_limit');
      return json(res, 200, result);
    }
    if (method === 'POST' && path === '/auth/device/cancel') {
      await identity.cancel(browser);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && path === '/api/logout') {
      res.setHeader('Set-Cookie', clearOAuthCookies());
      await identity.signOut(browser, state.recovery);
      return json(res, 200, { ok: true });
    }
    const accessId = method === 'POST' ? copilotAccess.exec(path)?.[1] : undefined;
    const validationId = queued && (queuedPost || (method === 'GET' && !queued[2])) ? queued[1] : undefined;
    if (!accessId && !validationId && !metadataId &&
        (method !== 'GET' || (path !== '/api/sessions' && (!match?.[1] || !id || !sessionIdPattern.test(id))))) {
      return fail(res, 404, 'invalid_request');
    }
    if (!state.session) return fail(res, 401, 'unauthorized');
    const session = state.session;
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    if (metadataId) {
      const result = await identity.repositoryMetadata(browser, session,
        async actor => !!await reads.read(actor, metadataId), abort.signal);
      if (res.destroyed) return;
      if (result.status !== 'checked' || !result.current()) return fail(res, 403, 'metadata_denied');
      return json(res, 200, { status: result.outcome });
    }
    if (accessId) {
      const result = await identity.testAccess(browser, session,
        async actor => !!await reads.read(actor, accessId), abort.signal);
      if (res.destroyed) return;
      if (result.status === 'unavailable') return fail(res, 503, 'access_unavailable');
      if (result.status === 'busy') return fail(res, 409, 'access_busy');
      if (result.status !== 'completed' || !result.current()) return fail(res, 403, 'access_denied');
      return json(res, 200, { status: 'completed' });
    }
    const input = queuedPost ? await validationInput(req, bytes) : undefined;
    if (res.destroyed) return;
    if (queuedPost && !input) return fail(res, 400, 'invalid_request');
    const authorize = () => identity.authorize(browser, session, abort.signal);
    const result = await authorize();
    if (res.destroyed) return;
    if (result.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
    if (result.status !== 'verified') return fail(res, 401, 'unauthorized');
    if (validationId) {
      if (!await reads.read(result.actor, validationId)) return fail(res, 403, 'forbidden');
      const checked = await authorize();
      if (res.destroyed) return;
      if (checked.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
      if (checked.status !== 'verified' || !checked.current()) return fail(res, 401, 'unauthorized');
      if (!validation) return fail(res, 503, 'validation_unavailable');
      const { accountId, generation } = checked.binding;
      const submitting = input?.content === fixedValidationContent && !queued?.[2];
      // Only a fixed explicit submission enters the queue. An alternate
      // bounded action token is compared against an existing request only.
      const request = input && { ...input, accountId, sessionId: validationId };
      const value = !request ? await validation.status(accountId, validationId) : submitting
        ? await validation.submit({ ...request, generation }) : await validation.lookup(request);
      if (res.destroyed) return;
      const refreshed = await authorize();
      if (res.destroyed) return;
      if (refreshed.status === 'unavailable') return fail(res, 503, 'identity_unavailable');
      if (refreshed.status !== 'verified') return fail(res, 401, 'unauthorized');
      const readable = await reads.read(refreshed.actor, validationId);
      if (res.destroyed) return;
      if (!refreshed.current()) return fail(res, 401, 'unauthorized');
      if (!readable) return fail(res, 403, 'forbidden');
      if (value === 'forbidden') return fail(res, 403, 'forbidden');
      if (value === 'conflict') return fail(res, 409, 'request_conflict');
      if (value === 'invalid' || (value === 'missing' && !queued?.[2])) return fail(res, 400, 'invalid_request');
      if (value === 'missing') return fail(res, 404, 'request_unknown');
      return Array.isArray(value) ? json(res, 200, { validations: value }) : json(res, submitting ? 202 : 200, value);
    }
    const data = id ? await reads.read(result.actor, id) : await reads.list(result.actor);
    if (res.destroyed) return;
    if (!result.current()) return fail(res, 401, 'unauthorized');
    if (!data) return fail(res, 403, 'forbidden');
    return json(res, 200, { viewer: result.actor, data });
  }
  const server = createServer({ cert, key, requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    void route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) fail(res, 503, 'storage_unavailable');
      else if (!res.destroyed) res.destroy();
    });
  });
  const sockets = new Set<Duplex>();
  // The HTTP parser can reject framing before a request reaches route().
  server.on('clientError', (_error, socket) => {
    if (!socket.writable || socket.destroyed) return socket.destroy();
    socket.end('HTTP/1.1 400 Bad Request\r\nCache-Control: private, no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(authority.port), authority.hostname, () => {
      server.off('error', reject);
      resolve();
    });
  });
  let stopping: Promise<void> | undefined;
  return {
    close() {
      if (stopping) return stopping;
      const retired = identity.close();
      const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      stopping = Promise.all([retired, closed]).then(() => {});
      for (const socket of sockets) socket.destroy();
      return stopping;
    },
  };
}
