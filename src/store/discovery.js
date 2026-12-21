import { ServiceError, sessionActors } from './common.js';

const states = new Set(['empty', 'active', 'queued', 'stopped', 'blocked', 'waiting', 'completed', 'failed', 'interrupted']);
const string = value => typeof value === 'string' ? value.trim() : '';
const parameter = (options, names) => {
  for (const name of names) if (options[name] !== undefined) {
    if (typeof options[name] !== 'string') throw new ServiceError(400, 'Invalid discovery filter.');
    return options[name].trim();
  }
  return '';
};
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) throw new ServiceError(400, 'Invalid discovery date.');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value.slice(0, 10)) throw new ServiceError(400, 'Invalid discovery date.');
  return parsed;
};
const bound = (value, end = false) => {
  if (!value) return undefined;
  const parsed = date(value);
  return end && value.length === 10 ? parsed + 86400000 - 1 : parsed;
};
const actor = (value, current) => {
  if (!value) return undefined;
  if (value.toLowerCase() === 'me') return current?.id || '';
  if (!id(value)) throw new ServiceError(400, 'Invalid discovery actor.');
  return value;
};
const actorMatches = (value, expected) => value?.id === expected || typeof value?.login === 'string' && value.login.toLowerCase() === expected.toLowerCase();
const state = value => {
  if (value !== undefined && typeof value !== 'string' && !Array.isArray(value)) throw new ServiceError(400, 'Invalid discovery status.');
  const items = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [];
  if (items.some(item => typeof item !== 'string')) throw new ServiceError(400, 'Invalid discovery status.');
  const normalized = items.map(item => string(item).toLowerCase()).filter(item => item && item !== 'all' && item !== 'any');
  if (normalized.some(item => !states.has(item))) throw new ServiceError(400, 'Invalid discovery status.');
  return normalized;
};
const repository = value => {
  if (value === undefined) return;
  if (typeof value !== 'string') throw new ServiceError(400, 'Invalid discovery repository.');
  if (!value.trim()) return;
  const parts = value.split('/');
  if (parts.length !== 2 || !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(parts[0]) || parts[0].endsWith('-') || !/^[A-Za-z0-9_.-]{1,100}$/.test(parts[1]) || ['.', '..'].includes(parts[1])) throw new ServiceError(400, 'Invalid discovery repository.');
  return value.toLowerCase();
};
export function discoveryOptions(options = {}, current) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new ServiceError(400, 'Invalid discovery query.');
  const text = parameter(options, ['search', 'q']);
  if (text.length > 4000) throw new ServiceError(400, 'Discovery search must contain at most 4000 characters.');
  const sortValue = string(options.sort ?? options.sortBy ?? 'activity').toLowerCase();
  const split = sortValue.split(':');
  const sort = split[0] === 'creation' ? 'created' : split[0];
  if (!['activity', 'created', 'title'].includes(sort)) throw new ServiceError(400, 'Invalid discovery sort.');
  let direction = string(options.direction ?? options.order ?? options.sortDirection ?? split[1] ?? (sort === 'title' ? 'asc' : 'desc')).toLowerCase();
  if (['ascending', 'up'].includes(direction)) direction = 'asc';
  if (['descending', 'down'].includes(direction)) direction = 'desc';
  if (!['asc', 'desc'].includes(direction)) throw new ServiceError(400, 'Invalid discovery direction.');
  const number = (value, fallback, maximum) => {
    if (value === undefined || value === '') return fallback;
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value))) throw new ServiceError(400, 'Invalid discovery limit or offset.');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed > maximum || (maximum === 1000 && parsed < 1)) throw new ServiceError(400, 'Invalid discovery limit or offset.');
    return parsed;
  };
  const dateField = string(options.dateField ?? 'created').toLowerCase();
  if (!['created', 'activity'].includes(dateField)) throw new ServiceError(400, 'Invalid discovery date field.');
  const from = options.from ?? options.dateFrom ?? (dateField === 'activity' ? options.activityFrom : options.createdFrom);
  const to = options.to ?? options.dateTo ?? (dateField === 'activity' ? options.activityTo : options.createdTo);
  const createdFrom = bound(options.createdFrom ?? (dateField === 'created' ? from : undefined));
  const createdTo = bound(options.createdTo ?? (dateField === 'created' ? to : undefined), true);
  const activityFrom = bound(options.activityFrom ?? (dateField === 'activity' ? from : undefined));
  const activityTo = bound(options.activityTo ?? (dateField === 'activity' ? to : undefined), true);
  const exact = options.date ? [bound(options.date), bound(options.date, true)] : undefined;
  if ((createdFrom !== undefined && createdTo !== undefined && createdFrom > createdTo) || (activityFrom !== undefined && activityTo !== undefined && activityFrom > activityTo)) throw new ServiceError(400, 'Invalid discovery date range.');
  return { search: text, creator: actor(parameter(options, ['creator']), current), participant: actor(parameter(options, ['participant']), current), status: state(options.status), repository: repository(options.repository), sort, direction, limit: number(options.limit, 100, 1000), offset: number(options.offset, 0, 1000000), createdFrom, createdTo, activityFrom, activityTo, exact, dateField };
}
export function sessionMetadata(value) {
  const runs = value.runs || [];
  const title = typeof runs[0]?.task === 'string' && runs[0].task.trim() ? runs[0].task.trim() : value.id;
  const states = runs.length ? [...new Set(runs.map(run => run.state).filter(Boolean))] : ['empty'];
  const status = ['active', 'queued', 'stopped', 'blocked', 'waiting', 'failed', 'interrupted', 'completed'].find(item => states.includes(item)) || (runs.at(-1)?.state ?? 'empty');
  const dates = [value.createdAt, value.updatedAt, value.activityAt, ...runs.flatMap(run => [run.createdAt, ...(run.events || []).map(event => event.createdAt)])].filter(item => typeof item === 'string').map(Date.parse).filter(Number.isFinite);
  const activityAt = dates.length ? new Date(Math.max(...dates)).toISOString() : value.createdAt;
  return { id: value.id, title, createdAt: value.createdAt, updatedAt: value.updatedAt ?? activityAt, activityAt, status, states, ...(value.creator ? { creator: value.creator } : {}), participants: sessionActors(value) };
}
function matching(value, search) {
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  const fields = [{ type: 'session', text: value.id }];
  for (const run of value.runs || []) {
    if (typeof run.task === 'string') fields.push({ type: 'task', runId: run.id, text: run.task });
    if (typeof run.reason === 'string') fields.push({ type: 'reason', runId: run.id, text: run.reason });
    for (const event of run.events || []) if (typeof event.text === 'string') fields.push({ type: event.type, runId: run.id, seq: event.seq, text: event.text });
  }
  for (const note of value.notes || []) if (typeof note.text === 'string') fields.push({ type: 'note', noteId: note.id, runId: note.runId, text: note.text });
  if (terms.some(term => !fields.some(field => field.text.toLowerCase().includes(term)))) return;
  return fields.filter(field => terms.some(term => field.text.toLowerCase().includes(term))).slice(0, 3).map(field => {
    const text = field.text;
    const first = Math.min(...terms.map(term => text.toLowerCase().indexOf(term)).filter(index => index >= 0));
    const start = Math.max(0, (Number.isFinite(first) ? first : 0) - 60);
    return { ...field, text: text.slice(start, start + 240) };
  });
}
export function discover(values, options = {}, current, authorScope) {
  const query = discoveryOptions(options, current);
  const records = [];
  for (let value of values) {
    if (authorScope && value.creator?.id !== authorScope) continue;
    if (authorScope) {
      const runs = (value.runs || []).filter(run => run.author?.id === authorScope);
      const notes = (value.notes || []).filter(note => note.author?.id === authorScope);
      const participants = (value.participants || []).filter(actor => actor.id === authorScope);
      value = { ...value, runs, notes, participants };
    }
    const row = sessionMetadata(value);
    if (query.creator !== undefined && (query.creator ? !actorMatches(row.creator, query.creator) : !!row.creator)) continue;
    if (query.participant !== undefined && (query.participant ? !row.participants.some(actor => actorMatches(actor, query.participant)) : row.participants.length > 0)) continue;
    if (query.status.length && !query.status.some(status => row.states.includes(status))) continue;
    if (query.repository && !(value.runs || []).some(run => typeof run.repository === 'string' && run.repository.toLowerCase() === query.repository)) continue;
    const created = Date.parse(row.createdAt); const activity = Date.parse(row.activityAt);
    if (query.createdFrom !== undefined && created < query.createdFrom || query.createdTo !== undefined && created > query.createdTo) continue;
    if (query.activityFrom !== undefined && activity < query.activityFrom || query.activityTo !== undefined && activity > query.activityTo) continue;
    if (query.exact && (query.dateField === 'created' ? created < query.exact[0] || created > query.exact[1] : activity < query.exact[0] || activity > query.exact[1])) continue;
    if (query.search) {
      const matches = matching(value, query.search);
      if (!matches) continue;
      row.matches = matches;
    }
    records.push(row);
  }
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  records.sort((a, b) => {
    let primary = 0;
    if (query.sort === 'title') primary = a.title.localeCompare(b.title);
    else primary = compare(Date.parse(query.sort === 'created' ? a.createdAt : a.activityAt), Date.parse(query.sort === 'created' ? b.createdAt : b.activityAt));
    if (query.direction === 'desc') primary = -primary;
    return primary || (query.direction === 'desc' ? compare(b.id, a.id) : compare(a.id, b.id));
  });
  return records.slice(query.offset, query.offset + query.limit);
}
