import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// Single-writer synthetic service. PostgreSQL tables are query projections,
// never its source of truth. Publish before local commit so a dropped reply
// (including a failed local commit) still leaves an observable remote fact.
const file = 'c2-service';
export function simulator(fingerprint) {
  let current;
  const sign = data => fingerprint(['simulator', data]);
  function read() {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Service unavailable');
    const { data, seal } = JSON.parse(readFileSync(file, 'utf8'));
    if (sign(data) !== seal || (current && current !== seal)) throw Error('Service unavailable');
    current = seal;
    return data;
  }
  function save(path, data) {
    const seal = sign(data);
    writeFileSync(path, JSON.stringify({ data, seal }), { flag: 'wx', mode: 0o600, flush: true });
    if (path !== file) renameSync(path, file);
    const fd = openSync('.', 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    current = seal;
  }
  return {
    provision: () => save(file, { effects: [], states: [], number: 0 }),
    async load(db) {
      const { effects, states, number } = read();
      if (!Number.isSafeInteger(number) || number < 0 || states.some(({ state }) => state.number > number))
        throw Error('Conflicting service state');
      await db.query('TRUNCATE effects,simulated');
      for (const { id, body } of effects) await db.query('INSERT INTO effects(id,body) VALUES($1,$2)', [id, body]);
      for (const { request_id, state } of states) await db.query('INSERT INTO simulated VALUES($1,$2)', [request_id, state]);
      await db.query(`SELECT setval('simulated_number',$1,false)`, [number + 1]);
    },
    publish(requestId, state, effect) {
      const data = read();
      const row = data.states.find(s => s.request_id === requestId);
      if (effect) {
        if (!isDeepStrictEqual(row?.state, effect.body.before)) throw Error('Service changed');
        data.effects.push(effect);
      } else if (!row || row.state.merged || row.state.head !== state.head || row.state.number !== state.number)
        throw Error('Service changed');
      if (row) row.state = state;
      else data.states.push({ request_id: requestId, state });
      data.number = Math.max(data.number, state.number ?? 0);
      save(`${file}.next`, data);
    }
  };
}
