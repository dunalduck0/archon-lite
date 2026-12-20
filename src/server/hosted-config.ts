import { beneath, decode, privateDir, privateFile, readDatabaseSettings } from '../conversation/private-input.ts';

export async function hostedConfig() {
  if (process.platform !== 'linux') throw new Error('Hosted mode requires Linux');
  const authSource = process.env.C4_COPILOT_AUTH_SOURCE ?? 'scoped';
  if (authSource !== 'scoped' && (authSource !== 'arena-existing' || process.env.C4_COPILOT_LOGIN_DIR !== undefined)) {
    throw new Error('Invalid hosted authentication selection');
  }
  const [runtime, login] = await Promise.all([
    privateDir('C4_RUNTIME_DIR'),
    authSource === 'scoped' ? privateDir('C4_COPILOT_LOGIN_DIR') : undefined,
  ]);
  if (login && (runtime === login || beneath(runtime, login) || beneath(login, runtime))) {
    throw new Error('Overlapping hosted directories');
  }
  const dirs = login ? [runtime, login] : [runtime];
  const [database, cert, key, operator] = await Promise.all([
    readDatabaseSettings(dirs), privateFile('C4_TLS_CERT_FILE', undefined, dirs),
    privateFile('C4_TLS_KEY_FILE', undefined, dirs), privateFile('C4_OPERATOR_SECRET_FILE', undefined, dirs),
  ]);
  const secret = decode(operator).replace(/\r?\n$/, '');
  if (!/^[!-~]{32,512}$/.test(secret)) throw new Error('Invalid operator secret');
  return { database, runtime, cert, key, secret };
}
