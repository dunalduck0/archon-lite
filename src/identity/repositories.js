const repo = value => typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && value.split('/').every(part => part !== '.' && part !== '..' && !part.startsWith('.') && !part.endsWith('.'));
const parse = value => { if (!value) return []; if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { throw new Error('GitHub repository policy must be JSON.'); } };
const key = value => typeof value === 'string' ? value.toLowerCase() : undefined;
export class RepositoryPolicy {
  constructor(input = []) {
    this.entries = [];
    input = parse(input);
    const items = Array.isArray(input) ? input : input && typeof input === 'object' ? Object.entries(input).map(([id, value]) => typeof value === 'string' ? { id, repository: value } : { id, ...value }) : [];
    if (!Array.isArray(items) || items.length > 100) throw new Error('GitHub repository policy must contain at most 100 accounts.');
    for (const item of items) {
      if (!item || typeof item !== 'object' || !item.repository && !item.repositories) continue;
      const names = [item.id, item.login].filter(value => typeof value === 'string' && value.length <= 100).map(key);
      if (!names.length || names.some(name => this.entries.some(entry => entry.names.includes(name)))) throw new Error('GitHub repository policy account IDs/logins must be unique.');
      const repositories = item.repositories === undefined ? [item.repository] : item.repositories;
      if (!Array.isArray(repositories) || !repositories.length || repositories.length > 20 || repositories.some(value => !repo(value)) || item.repository !== undefined && !repositories.includes(item.repository)) throw new Error('GitHub repository policy repositories are invalid.');
      if (Object.hasOwn(item, 'checks') && typeof item.checks !== 'boolean' || Object.hasOwn(item, 'automaticMerge') && typeof item.automaticMerge !== 'boolean' || item.ineligibleReviewers !== undefined && (!Array.isArray(item.ineligibleReviewers) || item.ineligibleReviewers.some(value => typeof value !== 'string'))) throw new Error('GitHub repository policy options are invalid.');
      this.entries.push({ names, repositories, repository: item.repository || repositories[0], checks: item.checks ?? true, automaticMerge: item.automaticMerge ?? false, ineligibleReviewers: (item.ineligibleReviewers || []).map(key) });
    }
  }
  entry(actor) { const names = [key(actor?.id), key(actor?.login)].filter(Boolean); return this.entries.find(entry => entry.names.some(name => names.includes(name))); }
  repository(actor) { return this.entry(actor)?.repository; }
  repositories(actor) { return this.entry(actor)?.repositories || []; }
  allows(actor, repository) { return !!repository && this.repositories(actor).some(value => key(value) === key(repository)); }
  target(actor, repository) { return this.repositories(actor).find(value => key(value) === key(repository)); }
  checks(repository) { return this.entries.find(entry => entry.repositories.some(value => key(value) === key(repository)))?.checks ?? true; }
  automatic(actor, repository) { return !!this.entry(actor)?.automaticMerge && this.allows(actor, repository); }
  reviewerEligible(repository, reviewer) { return !this.entries.find(entry => entry.repositories.some(value => key(value) === key(repository)))?.ineligibleReviewers.includes(key(reviewer)); }
}
export function repositoryPolicy(options) {
  if (options instanceof RepositoryPolicy) return options;
  if (options !== undefined) return new RepositoryPolicy(options);
  return new RepositoryPolicy(process.env.GITHUB_REPOSITORIES || process.env.IDENTITY_ROSTER || []);
}
