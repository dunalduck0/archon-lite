import { homedir } from 'node:os';
import { join } from 'node:path';
import { openOAuthGrantStore, readOAuthGrantKey } from '../conversation/oauth-grant-store.ts';
import { privateFile, readDatabaseSettings } from '../conversation/private-input.ts';
import { oauthAccountActor, openOAuthWorkspaceReads } from '../conversation/workspace-store.ts';
import { githubQuotaFetch } from './github-quota.ts';
import { oauthAdmission } from './oauth-admission.ts';
import { listenOAuth, oauthOrigin } from './oauth-http.ts';
import { requireOAuthControlsSchema } from './oauth-pending-requests.ts';
import { githubOAuth } from './oauth-provider.ts';
import { oauthRepositoryAccounts, oauthRepositoryBinding } from './oauth-repository-binding.ts';
import { createOAuthValidationQueue } from './oauth-validation-queue.ts';
import { createOAuthValidationSlot } from './oauth-validation-slot.ts';
import { createOAuthValidationStore } from './oauth-validation-store.ts';

export { oauthRepositoryBinding } from './oauth-repository-binding.ts';

export function oauthMetadataOptions(request: typeof fetch = fetch) {
  return { binding: oauthRepositoryBinding, request };
}

export function oauthValidationRoutes(queue: Pick<ReturnType<typeof createOAuthValidationQueue>, 'submit'>,
  store: Pick<ReturnType<typeof createOAuthValidationStore>, 'lookup' | 'status'>) {
  return {
    lookup: store.lookup,
    status: store.status,
    async submit(input: Omit<Parameters<typeof queue.submit>[0], 'repositoryId' | 'repository'>) {
      const recorded = oauthRepositoryBinding(input.accountId);
      return recorded ? queue.submit({ ...input, ...recorded }) : 'forbidden' as const;
    },
  };
}

export async function startOAuth() {
  if (process.platform !== 'linux') throw new Error('Hosted OAuth requires Linux');
  const dispatchFlag = process.env.C4_OAUTH_PENDING_DISPATCH;
  if (dispatchFlag !== undefined && dispatchFlag !== '0' && dispatchFlag !== '1')
    throw new Error('Invalid pending dispatch opt-in');
  // The LAN process cannot host the loopback-only author runner, and no isolated transport is qualified.
  if (dispatchFlag === '1')
    throw new Error('Pending dispatch requires a qualified author runtime and approved transport');
  const publicRepo = process.env.C4_OAUTH_PUBLIC_REPO;
  if (publicRepo !== undefined && publicRepo !== '0' && publicRepo !== '1')
    throw new Error('Invalid public-repository OAuth opt-in');
  const github = githubQuotaFetch();
  const provider = githubOAuth(process.env.C4_OAUTH_CLIENT_ID, github, publicRepo === '1' ? 'public_repo' : '');
  const [database, cert, key, grantKey] = await Promise.all([
    readDatabaseSettings(), privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE'), readOAuthGrantKey(),
  ]);
  const reads = await openOAuthWorkspaceReads(database);
  const grants = await openOAuthGrantStore(database, grantKey, requireOAuthControlsSchema);
  const store = createOAuthValidationStore(grants);
  const { C4_OAUTH_ACCESS_DIR: runtimeDirectory, C4_OAUTH_ACCESS_CLI: cliExecutable } = process.env;
  const fixedEnabled = !!runtimeDirectory && !!cliExecutable;
  const slot = fixedEnabled ?
    createOAuthValidationSlot(join(homedir(), 'arena/c4'), async attempt => {
      if (!runtimeDirectory || !cliExecutable) return { status: 'unavailable' };
      const { createCopilotAccessRuntime } = await import('../model/copilot-access.ts');
      return createCopilotAccessRuntime({ runtimeDirectory, cliExecutable })(attempt);
    }, store) : undefined;
  const isAllowed = async (accountId: number, sessionId: string) =>
    oauthRepositoryAccounts.includes(accountId) && !!await reads.read(oauthAccountActor(accountId), sessionId);
  const queue = fixedEnabled && slot ? createOAuthValidationQueue({
    store,
    grants,
    account: provider.account,
    slot,
    isAllowed,
    observe: stage => console.log(`OAuth Copilot validation: ${stage}`),
  }) : undefined;
  const identity = oauthAdmission(provider, grants, oauthRepositoryAccounts, reads.isMember, undefined, {
    slot: fixedEnabled ? slot : undefined,
    observe: stage => console.log(`OAuth Copilot access: ${stage}`),
    observeRecovery: process.env.C4_OAUTH_RECOVERY_DIAGNOSTICS === '1'
      ? stage => console.log(`OAuth browser recovery: ${stage}`)
      : undefined,
  }, oauthMetadataOptions(github), oauthRepositoryBinding);
  try {
    const server = await listenOAuth(reads, identity, cert, key, queue && oauthValidationRoutes(queue, store));
    const stop = () => {
      const drained = queue?.close();
      void server.close().finally(async () => {
        try { await drained; } finally { await grants.close(); }
      }).catch(() => {
        console.error('Hosted OAuth shutdown could not be confirmed.');
        process.exitCode = 1;
      });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    void queue?.start();
    console.log(oauthOrigin);
  } catch (error) {
    identity.close();
    await queue?.close();
    await grants.close();
    throw error;
  }
}
