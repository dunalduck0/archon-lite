import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { databaseConfig } from '../server/database.js';
import { runtimeRole } from '../identity/migrations.js';
import { redactText } from '../redaction/index.js';
import {
  ConflictError, NotFoundError, SessionsStore, TurnError,
  type ListQuery, type Person, type SessionDetail, type SessionSummary, type Submission, type Task
} from './store.js';

export type { ListQuery, Message, Person, RunState, SessionDetail, SessionState, SessionSummary, SortField, SortOrder, Submission } from './store.js';
export { listLimit } from './store.js';

export type SessionsErrorCode = 'invalid' | 'not-found' | 'not-turn-holder' | 'conflict' | 'withheld';

/** A rejected request. Messages are fixed text that never repeats submitted content. */
export class SessionsError extends Error {
  constructor(readonly code: SessionsErrorCode, message: string) {
    super(message);
  }
}

export const maxTitleLength = 200;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const loginPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;
const sorts = new Set(['activity', 'created', 'title']);
const orders = new Set(['asc', 'desc']);

/** The shortest exact secret the redaction library accepts. */
const minSecretLength = 4;

const invalid = (message: string) => new SessionsError('invalid', message);

function author(value: Person): Person {
  if (!Number.isSafeInteger(value?.githubId) || value.githubId < 1) throw invalid('The author is not a valid GitHub account.');
  if (value.login !== null && (typeof value.login !== 'string' || !loginPattern.test(value.login))) {
    throw invalid('The author is not a valid GitHub account.');
  }
  return { githubId: value.githubId, login: value.login };
}

function requestId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid('The request is missing its identifier. Reload the page and try again.');
  return value.toLowerCase();
}

/** INV-8: redact once, as content enters; content that cannot be checked is withheld, not stored. */
function redacted(text: string, secrets: readonly string[]): string {
  try {
    return redactText(text, { exactSecrets: secrets });
  } catch {
    throw new SessionsError('withheld', 'This content could not be checked for secrets, so it was not saved.');
  }
}

function taskText(value: unknown, secrets: readonly string[]): string {
  if (typeof value !== 'string') throw invalid('Enter a task.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text) throw invalid('Enter a task.');
  if (text.includes('\0')) throw invalid('Remove the NUL character from the task.');
  return redacted(text, secrets);
}

function titleText(value: unknown, secrets: readonly string[]): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxTitleLength || /\p{Cc}/u.test(text)) {
    throw invalid(`Enter a title of at most ${maxTitleLength} characters on one line.`);
  }
  return redacted(text, secrets);
}

function repositoryName(value: unknown, secrets: readonly string[]): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!repositoryPattern.test(name)) throw invalid('Enter the target repository as owner/name.');
  if (redacted(name, secrets) !== name) throw invalid('Enter the target repository as owner/name.');
  return name;
}

function sessionId(value: string): string | null {
  return typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : null;
}

/** Identifies a request by its redacted content, so a retry matches what was stored and nothing unredacted is kept. */
function fingerprint(parts: readonly string[]): Buffer {
  return createHash('sha256').update(JSON.stringify(parts)).digest();
}

function task(person: Person, id: string, body: string, parts: readonly string[]): Task {
  return { author: person, requestId: id, requestHash: fingerprint(parts), body, runId: randomUUID() };
}

/**
 * Web → Sessions → PostgreSQL. Binds each task to its authenticated author and the session's repository and
 * acknowledges it only after its message and queued run commit together. Web checks admission first.
 */
export class Sessions {
  /** `secrets` are exact values Sessions knows; they are masked wherever they appear, not only in credential patterns. */
  constructor(private readonly store: SessionsStore, private readonly secrets: readonly string[] = []) {}

  static fromConfig(config: pg.ClientConfig): Sessions {
    if (config.user !== runtimeRole) throw new Error('Sessions requires the runtime database role');
    const password = typeof config.password === 'string' && config.password !== '' ? config.password : null;
    // A known secret too short for exact matching could be stored unmasked, so it is refused outright.
    if (password !== null && password.length < minSecretLength) {
      throw new Error(`Sessions requires a database password of at least ${minSecretLength} characters`);
    }
    return new Sessions(SessionsStore.fromConfig(config), password === null ? [] : [password]);
  }

  async createSession(member: Person, input: { requestId: unknown; title: unknown; repository: unknown; task: unknown }): Promise<Submission> {
    const person = author(member);
    const id = requestId(input.requestId);
    const title = titleText(input.title, this.secrets);
    const repository = repositoryName(input.repository, this.secrets);
    const body = taskText(input.task, this.secrets);
    return this.translate(() => this.store.createSession({
      sessionId: randomUUID(), title, repository, task: task(person, id, body, ['create', title, repository, body])
    }));
  }

  async submitTask(member: Person, session: string, input: { requestId: unknown; task: unknown }): Promise<Submission> {
    const person = author(member);
    const id = sessionId(session);
    if (!id) throw new SessionsError('not-found', 'This session does not exist.');
    const request = requestId(input.requestId);
    const body = taskText(input.task, this.secrets);
    return this.translate(() => this.store.submitTask(id, task(person, request, body, ['task', id, body])));
  }

  async list(query: ListQuery): Promise<SessionSummary[]> {
    if (!sorts.has(query.sort) || !orders.has(query.order)) throw invalid('Choose a listed sort and order.');
    for (const member of [query.creator, query.participant]) {
      if (member !== undefined && (!Number.isSafeInteger(member) || member < 1)) throw invalid('Choose a listed member.');
    }
    return this.store.list(query);
  }

  async session(id: string): Promise<SessionDetail | null> {
    const valid = sessionId(id);
    return valid ? this.store.session(valid) : null;
  }

  people(): Promise<Person[]> {
    return this.store.people();
  }

  close(): Promise<void> {
    return this.store.close();
  }

  private async translate(work: () => Promise<Submission>): Promise<Submission> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ConflictError) {
        throw new SessionsError('conflict', 'This request was already submitted with different content. Reload the page and submit again.');
      }
      if (error instanceof NotFoundError) throw new SessionsError('not-found', 'This session does not exist.');
      if (error instanceof TurnError) throw new SessionsError('not-turn-holder', 'Only the member holding the turn can submit tasks in this session.');
      throw error;
    }
  }
}

/** Builds Sessions from deployment settings with the restricted runtime role. */
export function sessionsFromEnvironment(env: NodeJS.ProcessEnv): Sessions {
  if (env.PGUSER && env.PGUSER !== runtimeRole) throw new Error('Sessions requires the runtime database role');
  return Sessions.fromConfig(databaseConfig({ ...env, PGUSER: runtimeRole }));
}
