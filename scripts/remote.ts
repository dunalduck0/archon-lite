// `npm run remote -- status|stop|logs [lines]|restart|db up|db status|db stop|db test` (C-07): controls
// the c1-archon service and the private c1-pg database on homeserver-dev. Exits non-zero with
// one clear line.
import { remote } from "./release.ts";
import { createReleaseOps } from "./release-ops.ts";
import { Failure } from "./ubuntu.ts";

try {
  await remote(process.argv.slice(2), createReleaseOps("remote", (line) => console.log(line)));
} catch (error) {
  if (error instanceof Failure) for (const line of error.details) console.error(`  ${line}`);
  const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`remote FAILED — ${reason}`);
  process.exitCode = 1;
}
