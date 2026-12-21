import { disposableRecovery, type Binding, type Candidate, type Settings, type Ticket, type StandIn } from '../src/server/oauth-pr-recovery.ts';

export const binding: Binding = Object.freeze({
  run: 'synthetic-run-1', attempt: 'synthetic-attempt-1', session: 'synthetic-session-1',
  author: 101, repositoryId: 301, repository: 'c4-fixture/recovery',
  source: 'refs/heads/synthetic-source', base: 'refs/heads/main', head: 'a'.repeat(40),
});
export const ticket: Ticket = Object.freeze({
  version: '06a9863f-733e-457e-9412-b5f1c358734a', correlation: 'c686b51c-95c3-492c-ab47-c51b5d697f26',
});

export function candidate(b = binding, t = ticket): Candidate {
  const { author, repositoryId, repository, source, base, head } = b;
  return { author, repositoryId, repository, source, base, head, correlation: t.correlation, id: 501, number: 12 };
}
export const complete = (candidates: unknown[]) => ({ complete: true, state: 'all', candidates });
export const reply = (data: unknown) => new Response(JSON.stringify(data));

export function standIn(overrides: Partial<StandIn> = {}) {
  const counts = { open: 0, lookup: 0 };
  const transport: StandIn = {
    async open(b, t, s) {
      counts.open++;
      return overrides.open ? overrides.open(b, t, s) : reply(candidate(b, t));
    },
    async lookup(b, t, s) {
      counts.lookup++;
      return overrides.lookup ? overrides.lookup(b, t, s) : reply(complete([candidate(b, t)]));
    },
  };
  return { transport, counts };
}

export type CrashCut = 'intent' | 'consume' | 'after lookup';
export type CrashInput = { settings: Settings; ticket?: Ticket };

// Only the disposable PostgreSQL suite forks this mode; no settings in argv/env.
if (process.platform === 'linux' && process.send && process.argv[2] === '--recovery-crash-child') {
  const cut = process.argv[3];
  if (cut !== 'intent' && cut !== 'consume' && cut !== 'after lookup') process.exit(2);
  const crash = () => { process.kill(process.pid, 'SIGKILL'); };
  const notify = (call: keyof StandIn) => new Promise<void>((resolve, reject) => {
    process.send?.(call, error => error ? reject(error) : resolve());
  });
  process.once('message', async ({ settings, ticket }: CrashInput) => {
    const caller = disposableRecovery(settings, {
      async open(b, t) { await notify('open'); return reply(candidate(b, t)); },
      async lookup(b, t) { await notify('lookup'); return reply(complete([candidate(b, t)])); },
    }, {
      afterCommit(stage) { if (stage === cut) crash(); },
      wire(stage) { if (cut === 'after lookup' && stage === 'settle') crash(); },
    });
    if (cut === 'intent') await caller.open(binding);
    else if (ticket) await caller.recover(binding, ticket);
    process.exit(3); // Reaching a result instead of the cut is a test failure.
  });
}
