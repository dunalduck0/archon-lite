import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';

export function webProtocol({ shared = false, oauth = 'github', protocol } = {}) {
  const production = shared && oauth === 'github';
  const value = protocol || (production ? 'https' : 'http');
  if (production && value === 'http') throw new Error('Shared production requires HTTPS; HTTP is available only for standalone or explicit OAuth test mode.');
  return value;
}

export async function transport({ protocol = 'http', cert, key } = {}) {
  if (!['http', 'https'].includes(protocol)) throw new Error('WEB_PROTOCOL must be http or https.');
  if (cert !== undefined && (typeof cert !== 'string' || !cert) || key !== undefined && (typeof key !== 'string' || !key)) throw new Error('TLS cert and key files must be supplied together.');
  if (protocol === 'http' && (cert !== undefined || key !== undefined)) throw new Error('TLS cert and key files require WEB_PROTOCOL=https.');
  if (protocol === 'http') return undefined;
  if (!cert || !key) throw new Error('HTTPS requires TLS cert and key files together.');
  let credentials;
  try { credentials = await Promise.all([readFile(cert), readFile(key)]); }
  catch { throw new Error('HTTPS cert or key file is unavailable.'); }
  return { cert: credentials[0], key: credentials[1] };
}

export function publicOrigin(protocol, configured) {
  if (protocol !== 'https' || configured === undefined || configured === '') return configured;
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url.origin;
  } catch { throw new Error('PUBLIC_ORIGIN must be an exact HTTPS origin.'); }
}

export function listener(app, credentials) {
  if (!credentials) return app;
  try { return createServer({ ...credentials, minVersion: 'TLSv1.2' }, app); }
  catch { throw new Error('HTTPS cert or key is invalid.'); }
}
