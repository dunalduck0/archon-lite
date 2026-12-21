import { ServiceError, validId, sanitized, taskHash, protectMemory, publicMemory } from '../store/common.js';

const failure = (status, message) => new ServiceError(status, message);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const field = (value, names) => { for (const name of names) if (value[name] !== undefined) return value[name]; };
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) throw failure(400, 'Invalid Memory date.');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value.slice(0, 10)) throw failure(400, 'Invalid Memory date.');
  return parsed;
};
const bound = (value, end = false) => value === undefined || value === '' ? undefined : date(value) + (end && value.length === 10 ? 86400000 - 1 : 0);
const integer = (value, fallback, maximum, minimum = 0) => {
  if (value === undefined || value === '') return fallback;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value))) throw failure(400, 'Invalid Memory limit or offset.');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) throw failure(400, 'Invalid Memory limit or offset.');
  return parsed;
};
export function memoryOptions(options = {}, current) {
  if (!object(options)) throw failure(400, 'Invalid Memory query.');
  const allowed = ['search', 'q', 'query', 'author', 'actor', 'creator', 'date', 'dateField', 'from', 'to', 'createdFrom', 'createdTo', 'updatedFrom', 'updatedTo', 'sort', 'direction', 'limit', 'offset'];
  if (Object.keys(options).some(key => !allowed.includes(key))) throw failure(400, 'Invalid Memory query.');
  if (typeof options.query === 'string' && /^\s*(?:select|insert|update|delete|drop|alter|create|with)\b/i.test(options.query)) throw failure(403, 'Raw SQL is denied.');
  const search = field(options, ['search', 'q', 'query']);
  if (search !== undefined && (typeof search !== 'string' || search.length > 4000)) throw failure(400, 'Invalid Memory search.');
  const value = field(options, ['author', 'actor', 'creator']);
  if (value !== undefined && (typeof value !== 'string' || value.length > 80)) throw failure(400, 'Invalid Memory author.');
  const author = value?.toLowerCase() === 'me' ? current?.id || '' : value;
  if (author && !validId(author)) throw failure(400, 'Invalid Memory author.');
  const dateField = options.dateField ?? 'updated';
  if (!['created', 'updated'].includes(dateField)) throw failure(400, 'Invalid Memory date field.');
  const from = options.from ?? (dateField === 'created' ? options.createdFrom : options.updatedFrom);
  const to = options.to ?? (dateField === 'created' ? options.createdTo : options.updatedTo);
  const createdFrom = bound(options.createdFrom ?? (dateField === 'created' ? from : undefined));
  const createdTo = bound(options.createdTo ?? (dateField === 'created' ? to : undefined), true);
  const updatedFrom = bound(options.updatedFrom ?? (dateField === 'updated' ? from : undefined));
  const updatedTo = bound(options.updatedTo ?? (dateField === 'updated' ? to : undefined), true);
  const exact = options.date ? [bound(options.date), bound(options.date, true)] : undefined;
  if (createdFrom !== undefined && createdTo !== undefined && createdFrom > createdTo || updatedFrom !== undefined && updatedTo !== undefined && updatedFrom > updatedTo) throw failure(400, 'Invalid Memory date range.');
  const sort = options.sort ?? 'updated';
  const direction = options.direction ?? 'desc';
  if (!['created', 'updated', 'id'].includes(sort) || !['asc', 'desc'].includes(direction)) throw failure(400, 'Invalid Memory sort.');
  return { search: typeof search === 'string' ? search.trim() : '', author, dateField, createdFrom, createdTo, updatedFrom, updatedTo, exact, sort, direction, limit: integer(options.limit, 100, 1000, 1), offset: integer(options.offset, 0, 1000000) };
}
export class Memory {
  constructor(store, redactor) { this.store = store; this.redactor = redactor || store?.redactor; }
  available() { return !!this.store?.memorySupported; }
  ensure() { if (!this.available()) throw failure(503, 'Memory requires PostgreSQL.'); }
  async search(search, options = {}, scope) { return this.query({ ...options, search }, scope); }
  async query(options = {}, scope) {
    this.ensure();
    const query = memoryOptions(options, scope?.actor);
    const values = await this.store.memoryList();
    const terms = query.search.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = [];
    for (const value of values) {
      const entry = await protectMemory(value, this.redactor);
      if (scope?.actor?.id && entry.author?.id !== scope.actor.id) continue;
      if (query.author !== undefined && (query.author ? entry.author?.id !== query.author && entry.author?.login?.toLowerCase() !== query.author.toLowerCase() : !!entry.author)) continue;
      const created = Date.parse(entry.createdAt); const updated = Date.parse(entry.updatedAt);
      if (query.createdFrom !== undefined && created < query.createdFrom || query.createdTo !== undefined && created > query.createdTo || query.updatedFrom !== undefined && updated < query.updatedFrom || query.updatedTo !== undefined && updated > query.updatedTo) continue;
      if (query.exact) { const target = query.dateField === 'created' ? created : updated; if (target < query.exact[0] || target > query.exact[1]) continue; }
      if (terms.some(term => ![entry.id, entry.text].some(text => typeof text === 'string' && text.toLowerCase().includes(term)))) continue;
      rows.push(entry);
    }
    rows.sort((a, b) => {
      const left = query.sort === 'id' ? a.id : Date.parse(a[`${query.sort}At`]);
      const right = query.sort === 'id' ? b.id : Date.parse(b[`${query.sort}At`]);
      const primary = left < right ? -1 : left > right ? 1 : 0;
      return (query.direction === 'asc' ? primary : -primary) || (query.direction === 'asc' ? a.id.localeCompare(b.id) : b.id.localeCompare(a.id));
    });
    return rows.slice(query.offset, query.offset + query.limit).map(publicMemory);
  }
  async read(id, scope) {
    this.ensure();
    if (!validId(id)) throw failure(400, 'Invalid Memory ID.');
    const value = await this.store.memoryRead(id);
    if (!value) throw failure(404, 'Memory entry not found.');
    const entry = await protectMemory(value, this.redactor);
    if (scope?.actor?.id && entry.author?.id !== scope.actor.id) throw failure(404, 'Memory entry not found.');
    return publicMemory(entry);
  }
  async write(operation, input, scope) {
    this.ensure();
    if (!['create', 'update'].includes(operation)) throw failure(403, 'Only Memory create/update operations are allowed.');
    if (!object(input)) throw failure(400, 'Invalid Memory arguments.');
    if (Object.keys(input).some(key => /sql|history|control|impersonat/i.test(key))) throw failure(403, 'Raw SQL, history and control operations are denied.');
    if (Object.keys(input).some(key => !['id', 'entryId', 'text', 'content', 'requestId', 'request_id', 'actor', 'author', 'actorId', 'authorId', 'runId', 'sourceRunId', 'generation', 'sessionId', 'operation'].includes(key))) throw failure(400, 'Invalid Memory arguments.');
    for (const key of ['actor', 'author', 'actorId', 'authorId']) if (input[key] !== undefined && (typeof input[key] === 'string' ? input[key] : input[key]?.id) !== scope?.actor?.id) throw failure(403, 'Actor impersonation is denied.');
    if (input.runId !== undefined && input.runId !== scope?.runId || input.sourceRunId !== undefined && input.sourceRunId !== scope?.runId || input.generation !== undefined && input.generation !== scope?.generation || input.sessionId !== undefined && input.sessionId !== scope?.sessionId) throw failure(403, 'Runtime scope cannot be changed.');
    if (input.operation !== undefined && ![operation, `memory_${operation}`].includes(input.operation)) throw failure(403, 'Only Memory create/update operations are allowed.');
    const requestId = field(input, ['requestId', 'request_id']);
    if (!validId(requestId)) throw failure(400, 'Invalid request ID.');
    const id = field(input, ['id', 'entryId']);
    if (id !== undefined && !validId(id) || operation === 'update' && id === undefined) throw failure(400, 'Invalid Memory ID.');
    const text = field(input, ['text', 'content']);
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw failure(400, 'Memory text must contain 1–4000 characters.');
    if (!scope?.actor?.id || !validId(scope.runId) || !validId(scope.sessionId)) throw failure(403, 'An admitted runtime scope is required.');
    const hash = taskHash(text);
    const safe = await sanitized(text, this.redactor);
    const result = await this.store.memoryWrite(scope, operation, requestId, id, safe, hash);
    return publicMemory(await protectMemory(result, this.redactor));
  }
}
