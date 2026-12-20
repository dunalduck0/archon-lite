import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const digest = token => createHash('sha256').update(token ?? '').digest('hex');
const operations = ['snapshot', 'observe', 'reconcile', 'push', 'open', 'reply', 'merge'];

export function fixtureIdentity(env, repositories) {
  const candidates = (env.C2_IDS ?? '').split(',');
  if ([env.C2_OAUTH, env.C2_SDK, env.C2_COPILOT_GRANTS, env.C2_REPOSITORY_GRANTS].some(v => v !== 'standin') ||
      candidates.length < 2 || new Set(candidates).size !== candidates.length ||
      candidates.some(id => !/^[1-9]\d{0,19}$/.test(id))) {
    throw Error('Configure explicit stand-ins and distinct verified numeric GitHub IDs.');
  }
  const accounts = new Map(candidates.map((id, i) => [`member-${i+1}`, id]));
  const copilot = new Map(candidates.map(id => [id, { author: id, service: 'copilot' }]));
  const repository = new Map(candidates.map(id => [id, new Map(repositories.map(repo =>
    [repo, new Map(operations.map(op => [op, { author: id, service: 'repository', repo, op }]))]))]));
  function authorize(author, service, repo, op) {
    const grant = service === 'copilot' && !repo && op === 'generate' ? copilot.get(author) :
      service === 'repository' ? repository.get(author)?.get(repo)?.get(op) : null;
    if (!grant || grant.author !== author || grant.service !== service ||
        (service === 'repository' && (grant.repo !== repo || grant.op !== op))) {
      throw Error(service === 'copilot' ? 'Copilot denied' : 'Repository denied');
    }
    return grant;
  }
  return { candidates, initial: candidates.slice(0, 2), accounts, copilot, repository, authorize };
}

// Private operator input only. Persist the denial set before changing a live
// grant, so a failed restore cannot silently enable a client.
export function operatorGrants({ copilot, repository }) {
  let denied = new Set(JSON.parse(readFileSync('c2-denied', 'utf8')));
  function select(service, author) {
    if (!repository.has(author) || !['copilot', 'merge'].includes(service)) throw Error('Invalid');
    return service === 'copilot' ? [copilot, author, { author, service }] :
      [repository.get(author).get('sample'), 'merge', { author, service: 'repository', repo: 'sample', op: 'merge' }];
  }
  for (const entry of denied) {
    const [grants, key] = select(...entry.split(':'));
    grants.delete(key);
  }
  return (service, author, allow) => {
    const [grants, key, grant] = select(service, author);
    const entry = `${service}:${author}`;
    if (denied.has(entry) !== allow) return;
    const next = new Set(denied);
    if (allow) next.delete(entry);
    else next.add(entry);
    writeFileSync('c2-denied.tmp', JSON.stringify([...next]));
    renameSync('c2-denied.tmp', 'c2-denied');
    denied = next;
    if (allow) grants.set(key, grant);
    else grants.delete(key);
  };
}

export function browserAccess(store, identity) {
  return {
    async login(account, previous) {
      const author = identity.accounts.get(account);
      if (!author) throw Error('Unauthorized');
      const token = randomUUID();
      await store.signIn(author, digest(previous), digest(token));
      return { author, token };
    },
    logout: token => store.signOut(digest(token)),
    access: token => store.access(digest(token)),
    change(actor, input) {
      if (!['approve', 'revoke'].includes(input?.action) || Object.keys(input).length !== 2 ||
          !identity.candidates.includes(input.id)) throw Error('Invalid');
      return store.membership(actor, input.action, input.id);
    }
  };
}

export function isolation(config) {
  const { identity, attest, recoverIsolation } = config;
  if (!identity) throw Error('Missing stand-ins');
  function verify(author) {
    try {
      if (identity.candidates.includes(author) && attest(author) === author) return;
    } catch { /* Unverifiable attribution is not ordinary scope denial. */ }
    throw Error('Isolation failed');
  }
  return { verify, initial: identity.initial, recoverIsolation, authorize: identity.authorize };
}
