import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { saveOAuthMemory, type MemorySave } from './note-store.ts';
import { privateFile } from './private-input.ts';
import { acquireWriter, type DatabaseSettings, type Writer } from './snapshot-store.ts';
import { oauthAccountActor, requireOAuthWorkspace, sessionIdPattern } from './workspace-store.ts';

const unavailable = () => new Error('Private OAuth storage unavailable');
const sessionRevoked = Symbol('session authority revoked');
const recoveryLifetime = 7 * 24 * 60 * 60 * 1000;
const validAccount = (id: number) => Number.isSafeInteger(id) && id > 0;
const validGrant = (token: string) => typeof token === 'string' && /^[!-~]{1,8192}$/.test(token);
const digestSecret = (secret: string) => createHash('sha256').update(secret).digest();
const validSecret = (secret: string) => typeof secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(secret);

type GrantRow = { generation: string; disabled: boolean; expires_ms: string | null; nonce: Buffer; tag: Buffer; ciphertext: Buffer };
type RecoveryRow = { account_id: string; expires_ms: string; verifier: Buffer };
const subkey = (key: Buffer, label: string) => Buffer.from(hkdfSync('sha256', key, '', label, 32));
const keyCheck = (key: Buffer) => subkey(key, 'c4-oauth-key-check-v1');

async function verifyKey(writer: Pick<Writer, 'query'>, expected: Buffer) {
  const { rows } = await writer.query<{ verifier: Buffer }>('SELECT verifier FROM public.c4_oauth_key_check WHERE singleton');
  const check = rows[0]?.verifier;
  if (rows.length !== 1 || !Buffer.isBuffer(check) || check.length !== 32 ||
      !timingSafeEqual(check, expected)) throw unavailable();
}

async function requireGrantTables(writer: Writer) {
  await writer.query('SELECT account_id, generation, disabled, expires_ms, nonce, tag, ciphertext FROM public.c4_oauth_grant LIMIT 0');
  await writer.query('SELECT digest, account_id, expires_ms, verifier FROM public.c4_oauth_recovery LIMIT 0');
}

// Offline upgrade, inside its already-owned writer transaction.
export async function requireOAuthGrantSchema(writer: Writer, key: Buffer) {
  await verifyKey(writer, keyCheck(key));
  await requireGrantTables(writer);
}

// Used only inside the explicit pristine-database provision transaction.
export async function installOAuthGrantSchema(writer: Writer, key: Buffer) {
  await writer.query(`CREATE TABLE public.c4_oauth_grant (
    account_id bigint PRIMARY KEY CHECK (account_id BETWEEN 1 AND 9007199254740991),
    generation uuid NOT NULL,
    disabled boolean NOT NULL,
    expires_ms bigint CHECK (expires_ms BETWEEN 1 AND 9007199254740991),
    nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
    tag bytea NOT NULL CHECK (octet_length(tag) = 16),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 8192)
  ); CREATE TABLE public.c4_oauth_recovery (
    digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
    account_id bigint NOT NULL REFERENCES public.c4_oauth_grant(account_id),
    expires_ms bigint NOT NULL CHECK (expires_ms BETWEEN 1 AND 9007199254740991),
    verifier bytea NOT NULL CHECK (octet_length(verifier) = 32)
  ); CREATE TABLE public.c4_oauth_key_check (
    singleton boolean PRIMARY KEY CHECK (singleton),
    verifier bytea NOT NULL CHECK (octet_length(verifier) = 32)
  )`);
  await writer.query('INSERT INTO public.c4_oauth_key_check VALUES (true, $1)', [keyCheck(key)]);
}

export async function readOAuthGrantKey() {
  try {
    const key = await privateFile('C4_OAUTH_KEY_FILE', 32);
    if (key.length !== 32) throw unavailable();
    return key;
  } catch {
    throw unavailable();
  }
}

const aad = (accountId: number, generation: string, disabled: boolean, expiresAt: number | null) =>
  Buffer.from(JSON.stringify(['c4-oauth-grant-v1', accountId, generation, disabled, expiresAt]));

export async function openOAuthGrantStore(settings: DatabaseSettings, key: Buffer,
  requireInstallation?: (query: Writer['query']) => Promise<void>) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw unavailable();
  const encryption = subkey(key, 'c4-oauth-grant-v1');
  const verification = subkey(key, 'c4-oauth-recovery-v1');
  const expectedKeyCheck = keyCheck(key);
  const verifier = (digest: Buffer, accountId: number, expiresAt: number) =>
    createHmac('sha256', verification).update(digest).update(JSON.stringify([accountId, expiresAt])).digest();
  const seal = (accountId: number, generation: string, disabled: boolean, token: string, expiresAt: number | null) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryption, nonce);
    cipher.setAAD(aad(accountId, generation, disabled, expiresAt));
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return { nonce, tag: cipher.getAuthTag(), ciphertext };
  };
  const unseal = (accountId: number, row: GrantRow) => {
    const decipher = createDecipheriv('aes-256-gcm', encryption, row.nonce, { authTagLength: 16 });
    decipher.setAAD(aad(accountId, row.generation, row.disabled, grantExpiry(row)));
    decipher.setAuthTag(row.tag);
    const token = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat([
      decipher.update(row.ciphertext), decipher.final(),
    ]));
    if (!validGrant(token)) throw unavailable();
    return token;
  };
  const grantExpiry = (row: GrantRow) => row.expires_ms === null ? null : Number(row.expires_ms);

  const writer = await acquireWriter(settings).catch(() => { throw unavailable(); });
  let tail: Promise<unknown> = Promise.resolve();
  let stopping = false;
  let writerLost = false;
  writer.onLoss(() => { writerLost = true; });
  function run<T>(action: () => Promise<T>, readOnly = false, beforeCommit?: (value: T) => void) {
    const result = tail.then(async () => {
      if (stopping) throw unavailable();
      let committing = false;
      try {
        await writer.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' :
          'BEGIN ISOLATION LEVEL REPEATABLE READ');
        await requireOAuthWorkspace(writer);
        await verifyKey(writer, expectedKeyCheck);
        const value = await action();
        beforeCommit?.(value);
        committing = true;
        if ((await writer.query('COMMIT')).command !== 'COMMIT') throw unavailable();
        return value;
      } catch (error) {
        // Never reconcile an unknown COMMIT into authority. On a confirmed
        // rollback the connection may still serve other, independent records.
        if (committing || (await writer.query('ROLLBACK').catch(() => undefined))?.command !== 'ROLLBACK') {
          writer.lose();
          await writer.close();
        } else if (error === sessionRevoked) throw error;
        throw unavailable();
      }
    });
    tail = result.catch(() => {});
    return result;
  }

  const grant = async (id: number, lock = true, connection: Pick<Writer, 'query'> = writer) =>
    (await connection.query<GrantRow>(`SELECT generation, disabled, expires_ms, nonce, tag, ciphertext
    FROM public.c4_oauth_grant WHERE account_id = $1${lock ? ' FOR UPDATE' : ''}`, [id])).rows[0];
  async function recovery(digest: Buffer, lock = true, connection: Pick<Writer, 'query'> = writer) {
    const row = (await connection.query<RecoveryRow>(`SELECT account_id, expires_ms, verifier FROM public.c4_oauth_recovery
      WHERE digest = $1${lock ? ' FOR UPDATE' : ''}`, [digest])).rows[0];
    if (!row) return undefined;
    const accountId = Number(row.account_id);
    const expiresAt = Number(row.expires_ms);
    if (!validAccount(accountId) || !Number.isSafeInteger(expiresAt) || expiresAt <= 0 ||
        !Buffer.isBuffer(row.verifier) || row.verifier.length !== 32 ||
        !timingSafeEqual(row.verifier, verifier(digest, accountId, expiresAt))) throw unavailable();
    return { accountId, expiresAt };
  }

  function validUntil(accountId: number, generation: string, recoveryExpiry: number, row: GrantRow | undefined) {
    if (!row || row.generation !== generation) return undefined;
    unseal(accountId, row); // Authenticate all grant metadata without exporting plaintext.
    const expiresAt = Math.min(recoveryExpiry, grantExpiry(row) ?? recoveryExpiry);
    return !row.disabled && Number.isSafeInteger(expiresAt) && Date.now() < expiresAt ? expiresAt : undefined;
  }

  async function disableRow(accountId: number, row: GrantRow, token: string) {
    const { generation } = row;
    const { nonce, tag, ciphertext } = seal(accountId, generation, true, token, grantExpiry(row));
    const result = await writer.query(`UPDATE public.c4_oauth_grant SET disabled = true, nonce = $3, tag = $4, ciphertext = $5
      WHERE account_id = $1 AND generation = $2`, [accountId, generation, nonce, tag, ciphertext]);
    if (result.rowCount !== 1) throw unavailable();
  }

  async function exactGrant(accountId: number, generation: string) {
    const row = await grant(accountId);
    if (!row || row.generation !== generation) return undefined;
    const token = unseal(accountId, row);
    if (row.disabled) return undefined;
    const expiry = grantExpiry(row);
    if (expiry !== null && expiry <= Date.now()) {
      await disableRow(accountId, row, token);
      return undefined;
    }
    return { token };
  }

  async function sessionTransaction<T>(authority: {
    secret: string; accountId: number; generation: string; id: string; fresh: () => boolean;
  }, readOnly: boolean, action: (context: { query: Writer['query']; actor: string; claimant: string; current: () => boolean }) => Promise<T>) {
    const { secret, accountId, generation, id, fresh } = authority;
    if (!validSecret(secret) || !validAccount(accountId) || !sessionIdPattern.test(id)) return;
    const actor = oauthAccountActor(accountId);
    let expiry = Infinity;
    const current = () => !stopping && fresh() && Date.now() < expiry;
    try {
      const result = await run(async () => {
        if (!current()) return;
        const binding = await recovery(digestSecret(secret), !readOnly);
        if (binding?.accountId !== accountId) return;
        expiry = binding.expiresAt;
        if (!current()) return;
        const row = await grant(accountId, !readOnly);
        const until = validUntil(accountId, generation, expiry, row);
        if (until === undefined) return;
        expiry = until;
        if (!current()) return;
        const session = (await writer.query<{ claimant: string }>(`SELECT claimant FROM public.c4_session
          WHERE workspace_id = 1 AND id = $1${readOnly ? '' : ' FOR UPDATE'}`, [id])).rows[0];
        if (!session || !current()) return;
        const member = await writer.query(`SELECT 1 FROM public.c4_membership
          WHERE workspace_id = 1 AND actor = $1${readOnly ? '' : ' FOR SHARE'}`, [actor]);
        if (member.rowCount !== 1 || !current()) return;
        return { value: await action({ query: writer.query, actor, claimant: session.claimant, current }), current };
      }, readOnly, result => {
        if (result && !current()) throw sessionRevoked;
      });
      return result?.current() ? result : undefined;
    } catch (error) {
      if (error !== sessionRevoked) throw error;
    }
  }

  try {
    await run(async () => {
      await requireGrantTables(writer);
      await requireInstallation?.(writer.query);
    }, !!requireInstallation);
  } catch {
    await writer.close();
    throw unavailable();
  }
  return {
    sessionTransaction,
    async saveMemory(authority: { secret: string; accountId: number; generation: string; fresh: () => boolean },
      operation: MemorySave) {
      const { secret, accountId, generation, fresh } = authority;
      if (!validSecret(secret) || !validAccount(accountId)) return;
      const actor = oauthAccountActor(accountId);
      let expiry = Infinity;
      const current = () => !stopping && fresh() && Date.now() < expiry;
      try {
        const result = await run(async () => {
          if (!current()) return;
          const binding = await recovery(digestSecret(secret));
          if (binding?.accountId !== accountId || !current()) return;
          const until = validUntil(accountId, generation, binding.expiresAt, await grant(accountId));
          if (until === undefined) return;
          expiry = until;
          if (!current()) return;
          const member = await writer.query(`SELECT 1 FROM public.c4_membership
            WHERE workspace_id = 1 AND actor = $1 FOR SHARE`, [actor]);
          if (member.rowCount !== 1 || !current()) return;
          return { value: await saveOAuthMemory(writer, actor, operation, current) };
        }, false, result => {
          if (result && (result.value === undefined || !current())) throw sessionRevoked;
        });
        return current() ? result?.value : undefined;
      } catch (error) {
        if (error !== sessionRevoked) throw error;
      }
    },
    async claimSession(secret: string, accountId: number, generation: string, id: string, fresh: () => boolean) {
      return !!await sessionTransaction({ secret, accountId, generation, id, fresh }, false,
        async ({ query, actor, claimant }) => {
          if (claimant !== actor && (await query(`UPDATE public.c4_session SET claimant = $1
            WHERE workspace_id = 1 AND id = $2`, [actor, id])).rowCount !== 1) throw unavailable();
        });
    },
    selectGeneration(accountId: number, generation: string) {
      if (!validAccount(accountId)) throw unavailable();
      return run(() => exactGrant(accountId, generation));
    },
    // For C-15 persistence only. The callback shares the writer and transaction,
    // but receives neither grant plaintext nor transaction/lifecycle methods.
    validationTransaction<T>(action: (transaction: {
      query: Writer['query'];
      hasGeneration(accountId: number, generation: string): Promise<boolean>;
    }) => Promise<T>) {
      return run(() => action({
        query: writer.query,
        hasGeneration: async (accountId, generation) => !!await exactGrant(accountId, generation),
      }));
    },
    async commit(accountId: number, token: string, grantExpiresAt: number | null = null) {
      if (!validAccount(accountId) || !validGrant(token) ||
          (grantExpiresAt !== null && (!Number.isSafeInteger(grantExpiresAt) || grantExpiresAt <= Date.now()))) throw unavailable();
      return run(async () => {
        const previous = await grant(accountId);
        if (previous) unseal(accountId, previous);
        const generation = randomUUID();
        const { nonce, tag, ciphertext } = seal(accountId, generation, false, token, grantExpiresAt);
        const secret = randomBytes(32).toString('base64url');
        const digest = digestSecret(secret);
        const expiresAt = Date.now() + recoveryLifetime;
        const inserted = await writer.query(`INSERT INTO public.c4_oauth_grant VALUES ($1, $2, false, $3, $4, $5, $6)
          ON CONFLICT (account_id) DO UPDATE SET generation = excluded.generation, disabled = false,
          expires_ms = excluded.expires_ms, nonce = excluded.nonce, tag = excluded.tag, ciphertext = excluded.ciphertext`,
        [accountId, generation, grantExpiresAt, nonce, tag, ciphertext]);
        const bound = await writer.query(`INSERT INTO public.c4_oauth_recovery VALUES ($1, $2, $3, $4)`,
          [digest, accountId, expiresAt, verifier(digest, accountId, expiresAt)]);
        if (inserted.rowCount !== 1 || bound.rowCount !== 1) throw unavailable();
        return { generation, secret, expiresAt };
      });
    },
    async searchValidUntil(secret: string, accountId: number, generation: string) {
      if (!validSecret(secret) || !validAccount(accountId)) return undefined;
      return run(async () => {
        const binding = await recovery(digestSecret(secret), false);
        if (binding?.accountId !== accountId) return undefined;
        return validUntil(accountId, generation, binding.expiresAt, await grant(accountId, false));
      }, true);
    },
    async memoryValidUntil(connection: Pick<Writer, 'query'>, secret: string, accountId: number, generation: string) {
      // Respect the existing uncertain-commit fence without executing on the writer.
      if (stopping || writerLost) throw unavailable();
      if (!validSecret(secret) || !validAccount(accountId)) return undefined;
      await verifyKey(connection, expectedKeyCheck);
      const binding = await recovery(digestSecret(secret), false, connection);
      if (binding?.accountId !== accountId) return undefined;
      const row = await grant(accountId, false, connection);
      if (stopping || writerLost) throw unavailable();
      return validUntil(accountId, generation, binding.expiresAt, row);
    },
    async recoverForPR(secret: string, accountId: number, generation: string) {
      if (!validSecret(secret) || !validAccount(accountId)) return;
      const record = await run(async () => {
        const binding = await recovery(digestSecret(secret), false);
        if (binding?.accountId !== accountId) return;
        const row = await grant(accountId, false);
        if (!row || row.generation !== generation) return;
        const token = unseal(accountId, row);
        const expiresAt = Math.min(binding.expiresAt, grantExpiry(row) ?? binding.expiresAt);
        if (row.disabled || !Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt) return;
        return { accountId, generation, token, expiresAt };
      }, true);
      if (!stopping && !writerLost && record && Date.now() < record.expiresAt) return record;
    },
    async recover(secret: string) {
      if (!validSecret(secret)) return undefined;
      return run(async () => {
        const binding = await recovery(digestSecret(secret));
        if (!binding) return undefined;
        const row = await grant(binding.accountId);
        if (!row) throw unavailable();
        const token = unseal(binding.accountId, row);
        if (row.disabled || binding.expiresAt <= Date.now()) return undefined;
        const expiry = grantExpiry(row);
        if (expiry !== null && expiry <= Date.now()) {
          await disableRow(binding.accountId, row, token);
          return undefined;
        }
        return { ...binding, generation: row.generation, token };
      });
    },
    async disable(accountId: number, generation: string) {
      if (!validAccount(accountId)) throw unavailable();
      return run(async () => {
        const row = await grant(accountId);
        if (!row || row.generation !== generation) return false;
        const token = unseal(accountId, row);
        if (row.disabled) return false;
        await disableRow(accountId, row, token);
        return true;
      });
    },
    async invalidate(secret: string) {
      if (!validSecret(secret)) return;
      return run(async () => {
        const digest = digestSecret(secret);
        if (await recovery(digest)) await writer.query('DELETE FROM public.c4_oauth_recovery WHERE digest = $1', [digest]);
      });
    },
    async close() {
      stopping = true;
      await tail;
      await writer.close();
    },
  };
}
