import {
  KeyProviderError, parseGithubUserId, ValidationError, type AuthenticatedBrowserSession,
  type AuthWebPort, type GithubUserId, type SecretKeyProvider,
} from '../shared/index.js';
import { decrypt, encrypt } from './crypto.js';
import { clean, hash, one, rows, type Database } from './database.js';

interface CredentialRow {
  ciphertext: Buffer;
  version: number;
  reauthRequired: boolean;
  embeddingQuarantined: boolean;
}

export function credentialStore(db: Database, keys: Pick<SecretKeyProvider, 'getMasterKey'>) {
  async function keyed<T>(use: (key: Buffer) => T) {
    const key = await keys.getMasterKey();
    try {
      if (key.length !== 32) throw new KeyProviderError('Expected AES-256 master key');
      return use(key);
    } finally { key.fill(0); }
  }
  const seal = (context: string, text: string) => keyed(key => encrypt(key, context, Buffer.from(text)));
  const unseal = (context: string, data: Buffer) => keyed(key => decrypt(key, context, data).toString());
  const credential = (user: GithubUserId) => `credential:${parseGithubUserId(user)}`;
  const invalidateBrowserSessions: AuthWebPort['invalidateBrowserSessions'] = input => db.write(async c => {
    if (!input || (!input.browserSessionId && !input.githubUserId && input.invalidateAll !== true)) {
      throw new ValidationError('Explicit browser session revocation scope required');
    }
    await c.query(`DELETE FROM browser_sessions WHERE $1 OR
      (($2::text IS NULL OR cookie_hash=$2) AND ($3::bigint IS NULL OR github_user_id=$3))`,
    [input.invalidateAll === true, input.browserSessionId && hash(input.browserSessionId), input.githubUserId]);
  });
  return {
    storeEncryptedCredential: (user: GithubUserId, token: string) => db.write(async c => {
      const row = await one<{ version: number }>(c, `INSERT INTO user_credentials AS u(github_user_id,ciphertext)
        VALUES($1,$2) ON CONFLICT(github_user_id) DO UPDATE SET ciphertext=excluded.ciphertext,version=u.version+1,
        reauth_required=false,embedding_quarantined=false RETURNING version`, [user, await seal(credential(user), token)]);
      return row.version;
    }),
    loadEncryptedCredential: (user: GithubUserId) => db.read(async c => {
      const [row] = await rows<CredentialRow>(c, `SELECT ciphertext,version,reauth_required,embedding_quarantined
        FROM user_credentials WHERE github_user_id=$1`, [user]);
      if (!row) return null;
      const { ciphertext, ...flags } = row;
      return { ...flags, token: await unseal(credential(user), ciphertext) };
    }),
    casRefreshCredential: (user: GithubUserId, version: number, token: string) => db.write(async c => {
      const result = await c.query(`UPDATE user_credentials SET version=version+1,ciphertext=$3,
        reauth_required=false,embedding_quarantined=false WHERE github_user_id=$1 AND version=$2 AND NOT reauth_required`,
      [user, version, await seal(credential(user), token)]);
      return result.rowCount === 1;
    }),
    markCredentialReauthRequired: (user: GithubUserId, version?: number) => db.write(async c =>
      (await c.query(`UPDATE user_credentials SET reauth_required=true,version=version+1
        WHERE github_user_id=$1 AND ($2::int IS NULL OR version=$2)`, [user, version])).rowCount === 1),
    quarantineEmbedding: (user: GithubUserId, version?: number) => db.write(async c =>
      (await c.query(`UPDATE user_credentials SET embedding_quarantined=true
        WHERE github_user_id=$1 AND ($2::int IS NULL OR version=$2)`, [user, version])).rowCount === 1),
    storeOAuthState: (state: string, proof: string, expiresAt: string) => db.write(async c => {
      await c.query('INSERT INTO oauth_states(state_hash,proof,expires_at) VALUES($1,$2,$3)',
        [hash(state), await seal(`oauth:${hash(state)}`, proof), expiresAt]);
    }),
    consumeOAuthState: (state: string) => db.write(async c => {
      const [row] = await rows<{ proof: Buffer }>(c,
        'DELETE FROM oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING proof', [hash(state)]);
      return row ? unseal(`oauth:${hash(state)}`, row.proof) : null;
    }),
    createBrowserSession: (id: string, user: GithubUserId, login: string, csrf: string, expiresAt: string) =>
      db.write(async c => {
        await c.query(`INSERT INTO browser_sessions(cookie_hash,github_user_id,github_login,csrf,expires_at,auth_epoch)
          SELECT $1,$2,$3,$4,$5,auth_epoch FROM system_state`,
        [hash(id), parseGithubUserId(user), clean(login), await seal(`csrf:${hash(id)}`, csrf), expiresAt]);
      }),
    readBrowserSession: (id: string): Promise<AuthenticatedBrowserSession | null> => db.read(async c => {
      const [row] = await rows<Omit<AuthenticatedBrowserSession, 'browserSessionId' | 'csrfToken'> & { csrf: Buffer }>(c,
        `SELECT github_user_id,github_login,csrf,auth_epoch,expires_at FROM browser_sessions JOIN system_state USING(auth_epoch)
         WHERE cookie_hash=$1 AND expires_at>now() AND NOT recovery_mode`, [hash(id)]);
      if (!row) return null;
      const { csrf, ...rest } = row;
      return { ...rest, browserSessionId: id, csrfToken: await unseal(`csrf:${hash(id)}`, csrf) };
    }),
    invalidateBrowserSessions,
  };
}
