import type { RepositoryBinding } from './oauth-repository-metadata.ts';

export const oauthRepositoryAccounts: readonly number[] = Object.freeze([51274745, 371530974]);
const binding: Readonly<RepositoryBinding> = Object.freeze({
  repositoryId: 1506026676,
  repository: 'dunalduck0/archon-lite-arena-c4',
});

export function oauthRepositoryBinding(accountId: number) {
  return oauthRepositoryAccounts.includes(accountId) ? binding : undefined;
}
