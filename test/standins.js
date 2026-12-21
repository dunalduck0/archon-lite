import { createHash } from 'node:crypto';
import { GitHubOAuth } from '../src/identity/index.js';
import { ServiceError } from '../src/store/common.js';

export const syntheticRoster = [{ id: 'alice', login: 'Alice' }, { id: 'bob', login: 'Bob' }];
const challenge = value => createHash('sha256').update(value).digest('base64url');
export class StandInOAuth extends GitHubOAuth {
  constructor(options = {}) { super(options); this.standIn = true; }
  configure(origin) { return `${origin}/auth/callback`; }
  authorize(origin, state, verifier, account) {
    const url = new URL(`${origin}/auth/standin`);
    const code = challenge(verifier);
    url.search = new URLSearchParams({ state, code_challenge: code, code_challenge_method: 'S256', ...(account ? { account } : {}), code: `${account || 'alice'}.${code}` }).toString();
    return url.href;
  }
  async exchange({ code, verifier }) {
    const [account, value, extra] = typeof code === 'string' ? code.split('.') : [];
    if (!verifier || extra !== undefined || !['alice', 'bob', 'outsider'].includes(account) || value !== challenge(verifier)) throw new ServiceError(403, 'GitHub sign-in failed: invalid PKCE.');
    return account === 'outsider' ? { id: 'outsider', login: 'Outsider' } : syntheticRoster.find(item => item.id === account);
  }
  routes(app, { origin, cookie }) {
    app.get('/auth/standin', (req, res) => {
      if (typeof req.query.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(req.query.state) || req.query.state !== cookie(req)) return res.status(403).json({ error: 'Invalid GitHub sign-in state.' });
      const account = req.query.account || 'alice';
      if (!['alice', 'bob', 'outsider'].includes(account)) return res.status(403).json({ error: 'Invalid stand-in account.' });
      const url = new URL(`${origin(req)}/auth/callback`);
      if (typeof req.query.code !== 'string' || req.query.code !== `${account}.${req.query.code_challenge}`) return res.status(403).json({ error: 'Invalid stand-in PKCE.' });
      url.searchParams.set('state', req.query.state); url.searchParams.set('code', req.query.code);
      res.redirect(url.pathname + url.search);
    });
  }
}
