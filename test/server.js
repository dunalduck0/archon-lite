import { startServer } from '../src/web/server.js';
import { fixtureStart } from './fixture.js';
import { StandInOAuth, syntheticRoster } from './standins.js';
import './helpers.js';

const env = process.env;
const fixture = env.AGENT_MODE === 'fixture' || env.AGENT_MODE === undefined && env.IDENTITY_MODE === 'standalone';
const standin = env.GITHUB_OAUTH_MODE === 'standin';
const service = await startServer({ env: fixture ? { ...env, AGENT_MODE: 'fixture' } : env, agent: fixture ? { fixture: fixtureStart } : {}, ...(standin ? { oauth: new StandInOAuth() } : {}), ...(standin && env.IDENTITY_SEED === 'synthetic' ? { seed: syntheticRoster } : {}) });
process.on('SIGINT', () => { service.close().finally(() => process.exit()); });
process.on('SIGTERM', () => { service.close().finally(() => process.exit()); });
