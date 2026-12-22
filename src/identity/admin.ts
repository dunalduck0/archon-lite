import { operatorDatabaseConfig, IdentityStore, RosterFullError, githubAccountId, rosterLimit } from './store.js';

/** Operator-only roster command: `admit <github-account-id>` or `list`. Never run by Web. */
async function main(args: string[]): Promise<number> {
  const [command, value] = args;
  if (!(command === 'admit' && value !== undefined && args.length === 2) && !(command === 'list' && args.length === 1)) {
    console.error('Usage: admin.js admit <github-account-id> | admin.js list');
    return 2;
  }
  let store: IdentityStore | undefined;
  try {
    store = IdentityStore.fromConfig(operatorDatabaseConfig(process.env));
    if (command === 'list') {
      for (const member of await store.members()) console.log(`${member.githubId}\t${member.login ?? '(not signed in yet)'}`);
      return 0;
    }
    const id = githubAccountId(value);
    const result = await store.admit(id, rosterLimit(process.env.ROSTER_LIMIT));
    console.log(result === 'admitted' ? `Admitted GitHub account ${id}` : `GitHub account ${id} is already admitted`);
    return 0;
  } catch (error) {
    const known = error instanceof RosterFullError || (error instanceof Error && /^(ROSTER_LIMIT|GitHub account ID|PG[A-Z_]+ )/.test(error.message));
    console.error(known && error instanceof Error ? error.message : 'Roster command failed');
    return 1;
  } finally {
    await store?.close();
  }
}

process.exitCode = await main(process.argv.slice(2));
