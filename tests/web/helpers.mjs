import assert from 'node:assert/strict';
import { GitHubClient } from '../../dist/identity/github.js';
import { Identity } from '../../dist/identity/identity.js';
import { IdentityStore } from '../../dist/identity/store.js';
import { Sessions } from '../../dist/sessions/sessions.js';
import { createWebHandler } from '../../dist/web/server.js';
import { listen, startFakeGitHub } from '../identity/helpers.mjs';
import { runtimeConfig, sessionsDatabase } from '../sessions/helpers.mjs';

/** A minimal browser: one cookie jar, no automatic redirects. */
export class Browser {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async request(path, init = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(`${this.base}${path}`, { redirect: 'manual', ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      if (/Max-Age=0\b/.test(header)) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(index + 1));
    }
    return { status: response.status, location: response.headers.get('location'), headers: response.headers, body: await response.text() };
  }

  get(path) {
    return this.request(path);
  }

  post(path, form, headers = {}) {
    return this.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'null', ...headers },
      body: new URLSearchParams(form).toString()
    });
  }
}

/** Real PostgreSQL with Identity's and Sessions' tables, a fake GitHub and Web serving both modules. */
export async function sessionsSite(t, { sessions: provide, log = () => undefined } = {}) {
  const config = await sessionsDatabase(t);
  const store = IdentityStore.fromConfig(config);
  t.after(() => store.close());
  const sessions = Sessions.fromConfig(runtimeConfig(config));
  t.after(() => sessions.close());
  const fake = await startFakeGitHub(t);
  const identity = new Identity({ store, github: new GitHubClient('test-client', fake.endpoints), log });
  const base = await listen(t, createWebHandler(() => identity, provide ?? (() => sessions)));
  async function signIn(account) {
    await store.admit(account.githubId, 2);
    const browser = new Browser(base);
    assert.equal((await browser.get('/auth/github')).location, '/auth/github/device');
    const pending = await browser.get('/auth/github/device');
    const userCode = pending.body.match(/<code class="user-code"[^>]*>([A-Z0-9-]+)<\/code>/)?.[1];
    assert.ok(userCode);
    fake.approve(userCode, { id: account.githubId, login: account.login });
    assert.equal((await browser.get('/auth/github/device')).location, '/');
    return browser;
  }
  return { config, store, sessions, fake, base, signIn, browser: () => new Browser(base) };
}

/** The hidden fields of the form posting to `action`. */
export function formFields(page, action) {
  const form = page.body.match(new RegExp(`<form method="post" action="${action.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"[^>]*>([\\s\\S]*?)</form>`))?.[1];
  assert.ok(form, `form ${action}`);
  const field = name => form.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1];
  return { csrf: field('csrf'), request: field('request') };
}
