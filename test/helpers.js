import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { chromium } from 'playwright';
process.env.GITHUB_REPOSITORIES ||= JSON.stringify([
  { id: '51274745', login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena-c5', automaticMerge: true, ineligibleReviewers: ['dunalduck2'] },
  { id: '371530974', login: 'dunalduck2', repository: 'dunalduck2/archon-lite-arena-bob', checks: false },
  { id: 'alice', login: 'Alice', repository: 'dunalduck0/archon-lite-arena-c5', automaticMerge: true, ineligibleReviewers: ['dunalduck2'] },
  { id: 'bob', login: 'Bob', repository: 'dunalduck2/archon-lite-arena-bob', checks: false }
]);

export function edgeContext(profile, options = {}) {
  const edge = process.env.EDGE_PATH || ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/microsoft-edge', '/opt/microsoft/msedge/msedge'].find(existsSync);
  if (!edge) throw new Error('Microsoft Edge executable not found; set EDGE_PATH');
  return chromium.launchPersistentContext(profile, { executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--profile-directory=c5-edge'], timeout: 15000, ...options });
}

export async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'c5-'));
  t?.after(() => rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  return path;
}

export async function port() {
  for (let candidate = 4500; candidate <= 4599; candidate++) {
    const lock = join(tmpdir(), `c5-port-${candidate}`);
    try { mkdirSync(lock); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try { const owner = Number(readFileSync(join(lock, 'owner'), 'utf8')); process.kill(owner, 0); continue; }
      catch (e) { if (e.code === 'ENOENT') continue; if (e.code !== 'ESRCH') throw e; rmSync(lock, { recursive: true, force: true }); try { mkdirSync(lock); } catch { continue; } }
    }
    writeFileSync(join(lock, 'owner'), String(process.pid));
    let held = true;
    const release = () => { if (held) { held = false; rmSync(lock, { recursive: true, force: true }); } };
    process.once('exit', release);
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(candidate, '127.0.0.1', resolve); });
      await new Promise(resolve => server.close(resolve));
      return candidate;
    } catch (error) { release(); if (error.code !== 'EADDRINUSE') throw error; }
  }
  throw new Error('No available c5 port (4500–4599)');
}

export async function waitFor(check, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const value = await check(); if (value) return value; } catch (error) { if (error.fatal) throw error; }
    await new Promise(resolve => setTimeout(resolve, 70));
  }
  throw new Error('Timed out waiting for expected state');
}

export function service({ port, data, mode = 'fixture', delay = '900', fixture = '', extra = {}, npm = false }) {
  const args = npm ? [process.env.npm_execpath, 'start'] : ['test/server.js'];
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(), env: { ...process.env, IDENTITY_MODE: 'standalone', PORT: String(port), DATA_DIR: data, ...(npm ? {} : { AGENT_MODE: mode }), FIXTURE_DELAY: delay, FIXTURE_FAIL: fixture, ...extra },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', b => { output = (output + b).slice(-2500); });
  child.stderr.on('data', b => { output = (output + b).slice(-2500); });
  child.on('error', error => { output += error.message; });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin, child,
    async ready() { return waitFor(async () => { if (child.exitCode !== null) { const error = new Error('Service exited before HTTP readiness.'); error.fatal = true; throw error; } const res = await fetch(`${origin}/health`); return res.ok; }); },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const done = once(child, 'exit');
      const match = npm && output.match(/pid=(\d+)/);
      if (match) { try { process.kill(Number(match[1])); } catch {} } else child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { await done; } finally { clearTimeout(timer); }
    },
    output() { return output; }
  };
}

export async function request(origin, path, method = 'GET', body) {
  const result = await fetch(`${origin}${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: result.status, body: await result.json() };
}
