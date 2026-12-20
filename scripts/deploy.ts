// `npm run deploy` (C-07, Flow 2): ships the current local commit to homeserver-dev as a new
// release and makes it the running c1-archon service. Exits non-zero with one clear line.
import { deploy } from "./release.ts";
import { createReleaseOps } from "./release-ops.ts";
import { Failure } from "./ubuntu.ts";

try {
  await deploy(createReleaseOps("deploy", (line) => console.log(line)));
} catch (error) {
  if (error instanceof Failure) for (const line of error.details) console.error(`  ${line}`);
  const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`deploy FAILED — ${reason}`);
  process.exitCode = 1;
}
