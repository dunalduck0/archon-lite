import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { listenConversation } from '../src/server/http.ts';

export class Interrupted extends Error {}
export class BrowserSetupFailure extends Error {}

export async function waitForOwnEndpoint(origin: string, signal: AbortSignal) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const ready = await fetch(`${origin}/api/conversation`, { signal: AbortSignal.any([signal, AbortSignal.timeout(500)]) });
      if (ready.ok && (await ready.json()).pending === false) return;
    } catch {
      signal.throwIfAborted();
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Fixture readiness failed');
}

export async function withBrowser(
  signal: AbortSignal,
  run: (fixture: {
    origin: string;
    context: Awaited<ReturnType<typeof chromium.launchPersistentContext>>;
    root: string;
    version: string;
    closeBrowser: () => Promise<void>;
    reopenBrowser: () => ReturnType<typeof chromium.launchPersistentContext>;
  }) => Promise<void>,
  chat?: Parameters<typeof listenConversation>[0],
  hosted?: { origin: string; spki: string; headed?: boolean },
) {
  if (process.platform !== 'win32') throw new Error('Edge acceptance requires Windows');
  signal.throwIfAborted();
  const root = await mkdtemp(join(tmpdir(), 'c4-edge-'));
  const profile = join(root, 'profile');
  let server: Awaited<ReturnType<typeof listenConversation>> | undefined;
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  let closing: Promise<void> | undefined;
  let phase = 'bind';
  const close = () => closing ??= Promise.allSettled([context?.close(), server?.close()]).then(results => {
    if (results.some(result => result.status === 'rejected')) throw new Error('Fixture cleanup failed');
  });
  const interrupt = () => { void close().catch(() => {}); };
  try {
    if (!hosted) server = await listenConversation(chat);
    const origin = hosted?.origin ?? server?.origin;
    if (!origin) throw new Error('Endpoint unavailable');
    phase = 'readiness';
    if (!hosted) await waitForOwnEndpoint(origin, signal);
    phase = 'profile';
    await mkdir(profile);
    if ((await readdir(profile)).length !== 0) throw new Error('Edge profile is not fresh');
    const launchBrowser = async () => {
      phase = 'Edge launch';
      const launched = context = await chromium.launchPersistentContext(profile, {
        channel: 'msedge', headless: !hosted?.headed, timeout: 15_000, artifactsDir: root,
        env: { ...process.env, TMP: root, TEMP: root },
        args: ['--enable-automation', '--disable-background-networking', '--no-first-run',
          ...(hosted ? [`--ignore-certificate-errors-spki-list=${hosted.spki}`, '--no-proxy-server'] : [])],
        serviceWorkers: 'block',
      });
      if (signal.aborted) {
        await launched.close();
        signal.throwIfAborted();
      }
      await launched.route('**/*', route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      signal.throwIfAborted();
      phase = 'profile attestation';
      const session = await launched.newCDPSession(launched.pages()[0]);
      const { product } = await session.send('Browser.getVersion');
      const { arguments: browserArguments } = await session.send('Browser.getBrowserCommandLine');
      await session.detach();
      if (!browserArguments.includes(`--user-data-dir=${profile}`) ||
          browserArguments.some(argument => /^--headless(?:=|$)/.test(argument)) === !!hosted?.headed ||
          browserArguments.some(argument => /^(--ignore-certificate-errors|--allow-insecure-localhost)(=|$)/.test(argument)) ||
          (hosted && browserArguments.filter(arg => arg.startsWith('--ignore-certificate-errors-spki-list=')).join() !==
            `--ignore-certificate-errors-spki-list=${hosted.spki}`)) {
        throw new Error('Disposable Edge profile not confirmed');
      }
      const version = /^[\w -]+\/(\d+(?:\.\d+)+)$/.exec(product)?.[1];
      if (!version) throw new Error('Edge version unavailable');
      phase = 'fixture';
      return { context: launched, version };
    };
    const launched = await launchBrowser();
    signal.addEventListener('abort', interrupt, { once: true });
    await run({ origin, ...launched, root,
      async closeBrowser() {
        if (!context) throw new Error('Edge profile not open');
        // Closing a persistent context waits for its owned browser to exit.
        await context.close();
        context = undefined;
      },
      async reopenBrowser() {
        if (context) throw new Error('Edge profile still open');
        signal.throwIfAborted();
        return (await launchBrowser()).context;
      },
    });
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted();
    if (phase !== 'fixture') throw new BrowserSetupFailure(phase);
    throw error;
  } finally {
    signal.removeEventListener('abort', interrupt);
    try {
      await close();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }
}

export function interruption() {
  const controller = new AbortController();
  const stop = () => controller.abort(new Interrupted());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return { signal: controller.signal, dispose() {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  } };
}
