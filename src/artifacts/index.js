import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ServiceError, redact, sanitized, taskHash, validId } from '../store/common.js';
import { sdkFiles, sdkFileOpen, sdkFileReader, sdkFileWrite } from './files.js';
export { sdkHome, sdkFileKind, sdkFileHeaders, sdkFilePolicy } from './files.js';

const failure = (status, message) => new ServiceError(status, message);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const credentials = /^(?:password|passwd|pwd|secret|token|credential|credentials|authorization|proxyauthorization|apikey|accesskey|privatekey|key|signature|sig|cookie|setcookie|bearer|basicauth|sessiontoken|clientsecret|accesstoken|refreshtoken|idtoken|authtoken|githubtoken|secretkey)$/i;
const marker = '[REDACTED]';
const normalized = value => value.replace(/[^a-z0-9]/gi, '');
const sensitiveKey = value => {
  if (credentials.test(normalized(value))) return true;
  const parts = value.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return parts.some((part, index) => credentials.test(part) || part === 'auth' || part === 'jwt' || index < parts.length - 1 && credentials.test(`${part}${parts[index + 1]}`));
};
const actor = value => value?.id ? { id: value.id, ...(value.login ? { login: value.login } : {}) } : undefined;

export function artifactArguments(args, allowed) {
  if (!object(args)) throw failure(400, 'Invalid artifact arguments.');
  if (Object.keys(args).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Artifact runtime scope cannot be changed.');
  if (Object.keys(args).some(key => !allowed.includes(key))) throw failure(400, 'Invalid artifact arguments.');
}
export const artifactOptions = args => {
  artifactArguments(args, ['limit', 'offset']);
  const number = (value, fallback, maximum, minimum) => {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw failure(400, 'Invalid artifact limit or offset.');
    return value;
  };
  return { limit: number(args.limit, 20, 100, 1), offset: number(args.offset, 0, 1000000, 0) };
};
const id = value => {
  if (!validId(value)) throw failure(400, 'Invalid artifact ID.');
  return value;
};
const title = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 120) throw failure(400, 'Artifact title must contain 1–120 characters.');
  return value;
};
const content = (value, type) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 32000) throw failure(400, 'Artifact content must contain 1–32000 characters.');
  if (!['markdown', 'json'].includes(type)) throw failure(400, 'Invalid artifact type.');
  if (type === 'json') {
    try { return JSON.parse(value); } catch { throw failure(400, 'Artifact JSON must be complete and valid.'); }
  }
};
const safeText = async (value, redactor) => sanitized(value, redactor);
async function safeJson(value, redactor, key = '', sensitive = false) {
  if (typeof value === 'string') {
    if (sensitive || sensitiveKey(key)) return marker;
    return safeText(value, redactor);
  }
  sensitive ||= sensitiveKey(key);
  if (Array.isArray(value)) return Promise.all(value.map(item => safeJson(item, redactor, '', sensitive)));
  if (value && typeof value === 'object') {
    const entries = [];
    for (const [name, item] of Object.entries(value)) {
      const safe = await safeText(name, redactor);
      let unique = safe; let suffix = 2;
      while (entries.some(entry => entry[0] === unique)) unique = `${safe}#${suffix++}`;
      const protectedValue = await safeJson(item, redactor, name, sensitive);
      entries.push([unique, protectedValue]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}
export async function protectArtifact(value, redactor = redact) {
  if (!value) return value;
  const entry = structuredClone(value);
  entry.title = await safeText(entry.title, redactor);
  if (!entry.titleHash) entry.titleHash = taskHash(value.title);
  if (!entry.contentHash) entry.contentHash = taskHash(entry.content);
  if (entry.type === 'json') {
    let parsed;
    try { parsed = JSON.parse(entry.content); } catch { throw failure(503, 'Artifact content unavailable.'); }
    entry.content = JSON.stringify(await safeJson(parsed, redactor));
  } else {
    entry.content = await safeText(entry.content, redactor);
  }
  if (entry.actor) entry.actor = actor(entry.actor);
  return entry;
}
export function publicArtifact(value) {
  if (!value) return value;
  const { contentHash, titleHash, ...entry } = value;
  return entry;
}
export const metadata = value => {
  const { content, ...entry } = publicArtifact(value);
  return entry;
};
export class Artifacts {
  constructor(store, redactor, { baseDirectory = resolve(process.env.DATA_DIR || 'c5-data', 'sdk') } = {}) { this.store = store; this.redactor = redactor || store?.redactor; this.baseDirectory = baseDirectory; }
  currentRedactor() { return this.redactor?.get ? this.redactor.get() || this.store?.redactor : this.redactor || this.store?.redactor; }
  async create(input, scope) {
    artifactArguments(input, ['requestId', 'title', 'type', 'content']);
    if (!validId(input.requestId)) throw failure(400, 'Invalid artifact request ID.');
    title(input.title);
    content(input.content, input.type);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Artifact runtime scope is required.');
    const original = { titleHash: taskHash(input.title), contentHash: taskHash(input.content) };
    const safe = await protectArtifact({ id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'artifact_create', requestId: input.requestId, actor: actor(scope.actor), title: input.title, type: input.type, content: input.content, createdAt: new Date().toISOString(), ...original }, this.currentRedactor());
    const entry = await this.store.artifactCreate(scope, safe);
    return publicArtifact(await protectArtifact(entry, this.currentRedactor()));
  }
  async list(input, scope) {
    const options = artifactOptions(input);
    const values = await this.store.artifactList(scope, options);
    return Promise.all(values.map(async value => metadata(await protectArtifact(value, this.currentRedactor()))));
  }
  async read(input, scope) {
    artifactArguments(input, ['id']);
    const value = await this.store.artifactRead(scope, id(input.id));
    if (!value) throw failure(404, 'Artifact not found.');
    return publicArtifact(await protectArtifact(value, this.currentRedactor()));
  }
  async registerSDK(scope, sdkSessionId, options) {
    if (!this.store.sdkFileRegister) throw failure(503, 'SDK file registry unavailable.');
    return this.store.sdkFileRegister(scope, sdkSessionId, options);
  }
  async listSDK(scope) {
    if (!this.store.sdkFileList) throw failure(503, 'SDK file registry unavailable.');
    return this.store.sdkFileList(sdkFileReader(scope));
  }
  async writeFile(input, scope) {
    artifactArguments(input, ['path', 'content']);
    if (!scope?.runId || !scope?.actor?.id || scope.shared && !scope.checkAdmission || scope.active && !scope.active()) throw failure(409, 'SDK file runtime scope is stale.');
    const registrations = await this.listSDK(scope);
    const own = registrations.filter(item => item.runId === scope.runId);
    if (own.some(item => item.actor?.id !== scope.actor.id)) throw failure(409, 'SDK file runtime scope is stale.');
    const entry = own.at(-1);
    if (!entry) throw failure(503, 'SDK file registration unavailable.');
    const value = await sdkFileWrite(this.baseDirectory, entry, input.path, input.content);
    if (!value) throw failure(503, 'SDK file storage unavailable.');
    return value;
  }
  async listFiles(scope) {
    const registrations = await this.listSDK(scope);
    return sdkFiles(this.baseDirectory, registrations);
  }
  async openFile(scope, fileId, mode) {
    const registrations = await this.listSDK(scope);
    return sdkFileOpen(this.baseDirectory, registrations, fileId, mode);
  }
  async readFile(scope, fileId, mode) { return this.openFile(scope, fileId, mode); }
  async listSDKFiles(scope) { return this.listFiles(scope); }
  async readSDKFile(scope, fileId, mode) { return this.openFile(scope, fileId, mode); }
  async registerSDKSession(scope, sdkSessionId, options) { return this.registerSDK(scope, sdkSessionId, options); }
  async openSDKFile(scope, fileId, mode) { return this.openFile(scope, fileId, mode); }
}
