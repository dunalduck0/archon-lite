import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

const kept = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'LC_ALL', 'LC_CTYPE'];

export function gitEnv(extra) {
  const env = {};
  for (const key of kept) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_COUNT = '0';
  return { ...env, ...extra };
}

export function runGit(spawnImpl, args, env, capture) {
  return new Promise(resolveRun => {
    let child;
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(result);
    };
    const launch = spawnImpl ?? nodeSpawn;
    try {
      child = launch('git', args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      finish({ error: 'spawn' });
      return;
    }
    if (!child || typeof child.on !== 'function') {
      finish({ error: 'spawn' });
      return;
    }
    const out = [];
    const status = { code: null, redirect: false, credential: false, missing: false };
    const keepError = capture === 'status';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* process already gone */ }
      finish({ error: 'timeout', status: status.code, redirect: status.redirect, dropped: status.dropped === true, credential: status.credential === true, missing: status.missing === true });
    }, 180000);
    child.stdout?.on?.('data', chunk => { if (capture === true || capture === 'status') out.push(Buffer.from(chunk)); });
    if (capture !== true && capture !== 'status') child.stdout?.resume?.();
    child.stderr?.on?.('data', chunk => {
      if (!keepError) return;
      const text = Buffer.from(chunk).toString('utf8');
      const numbered = text.match(/returned error:\s*(\d{3})/) || text.match(/\bHTTP\/1\.[01]\s+(\d{3})\b/) || text.match(/\berror:\s*(\d{3})\b/);
      if (numbered) status.code = Number(numbered[1]);
      if (/redirect/i.test(text) && (/\b30[12378]\b/.test(text) || /unable to update url base|followRedirects/i.test(text))) status.redirect = true;
      if (/empty reply|RPC failed|early EOF|Connection reset|the remote end hung up|unable to send|unexpected disconnect/i.test(text)) status.dropped = true;
      if (/could not read Username|could not read Password|terminal prompts disabled|Authentication failed|authentication required/i.test(text)) status.credential = true;
      if (/couldn't find remote ref|no such ref|not our ref|fatal: bad object|ambiguous argument 'FETCH_HEAD'/i.test(text)) status.missing = true;
    });
    if (!keepError) child.stderr?.resume?.();
    child.on('error', () => finish({ error: 'spawn', status: status.code, redirect: status.redirect, credential: status.credential === true, missing: status.missing === true }));
    child.on('exit', code => finish({
      code: Number.isInteger(code) ? code : 1,
      stdout: capture === true || capture === 'status' ? Buffer.concat(out).toString('utf8') : '',
      status: status.code,
      redirect: status.redirect === true,
      dropped: status.dropped === true,
      credential: status.credential === true,
      missing: status.missing === true
    }));
  });
}

export function writeHelper(dir, socketPath) {
  const scriptPath = join(dir, 'askpass.mjs');
  const launcherPath = join(dir, process.platform === 'win32' ? 'askpass.cmd' : 'askpass');
  const script = [
    "import net from 'node:net';",
    'const prompt = process.argv[2] ?? "";',
    'const kind = /^username\\b/i.test(prompt) ? "U" : /^password\\b/i.test(prompt) ? "P" : "";',
    'if (!kind) process.exit(1);',
    'const socket = net.connect(process.env.C2_ASKPASS_SOCK);',
    "socket.setEncoding('utf8');",
    "let data = '';",
    "socket.on('connect', () => socket.write(kind));",
    "socket.on('data', chunk => { data += chunk; socket.end(); });",
    "socket.on('error', () => process.exit(1));",
    "socket.on('end', () => {",
    '  if (!data) process.exit(1);',
    "  process.stdout.write(data.endsWith('\\n') ? data : data + '\\n');",
    '});',
    ''
  ].join('\n');
  writeFileSync(scriptPath, script, { mode: 0o700 });
  if (process.platform === 'win32') {
    writeFileSync(launcherPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, { mode: 0o700 });
  } else {
    writeFileSync(launcherPath, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$1"\n`, { mode: 0o700 });
    chmodSync(launcherPath, 0o700);
  }
  return { scriptPath, launcherPath, socketPath };
}

export async function bindAskpass(token) {
  const helperDir = mkdtempSync(join(tmpdir(), 'c2-askpass-'));
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\c2-askpass-${randomUUID()}`
    : join(helperDir, 'sock');
  const used = { username: 0, password: 0, extra: false };
  const server = net.createServer(socket => {
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buf += chunk;
      if (buf === 'U') {
        used.username += 1;
        socket.end('x-access-token\n');
      } else if (buf === 'P' && used.password === 0) {
        used.password = 1;
        socket.end(`${token}\n`);
      } else if (buf === 'P') {
        used.extra = true;
        socket.destroy();
      } else if (buf.length > 1) socket.destroy();
    });
    socket.on('error', () => socket.destroy());
  });
  let channelClosed = false;
  let helperRemoved = false;
  const close = async () => {
    if (channelClosed) return;
    channelClosed = true;
    await new Promise(resolveClose => {
      try { server.close(() => resolveClose()); }
      catch { resolveClose(); }
    });
  };
  const remove = () => {
    if (helperRemoved) return;
    helperRemoved = true;
    rmSync(helperDir, { recursive: true, force: true });
  };
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(socketPath, () => resolveListen());
    });
    if (process.platform !== 'win32') chmodSync(socketPath, 0o600);
    const helper = writeHelper(helperDir, socketPath);
    const gitconfig = join(helperDir, 'gitconfig');
    writeFileSync(gitconfig, '', { mode: 0o600 });
    return {
      helperDir,
      socketPath,
      used,
      launcherPath: helper.launcherPath,
      scriptPath: helper.scriptPath,
      gitconfig,
      env: {
        GIT_ASKPASS: helper.launcherPath,
        GIT_CONFIG_GLOBAL: gitconfig,
        C2_ASKPASS_SOCK: socketPath,
        C2_ASKPASS_SCRIPT: helper.scriptPath,
        C2_ASKPASS_DIR: helperDir
      },
      close,
      remove
    };
  } catch (error) {
    await close();
    remove();
    throw error;
  }
}
