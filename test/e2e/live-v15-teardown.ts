import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO = "dunalduck0/archon-lite-arena";
const EVIDENCE_DIR = path.resolve("docs/versions/evidence");

// Close any open c3/v15-* scratch PRs on dunalduck0/archon-lite-arena
try {
  const openPrs = JSON.parse(
    execFileSync("gh", ["pr", "list", "-R", REPO, "--state", "open", "--json", "number,headRefName"], {
      encoding: "utf8",
    }),
  ) as Array<{ number: number; headRefName: string }>;
  for (const pr of openPrs) {
    if (pr.headRefName.startsWith("c3/v15-")) {
      execFileSync(
        "gh",
        ["pr", "close", String(pr.number), "-R", REPO, "--delete-branch", "--comment", "Closed during v1.5 clean teardown"],
        { stdio: "ignore" },
      );
    }
  }
} catch {
  // best-effort cleanup
}

const out = execFileSync("ssh", ["-o", "BatchMode=yes", "homeserver-dev", "bash", "-s"], {
  input: `
set -e
echo "=== 06 TEARDOWN CLEAN (PRODUCER: test/e2e/live-v15-teardown.ts) ==="
date -u
if [ -f ~/arena/c3/live/server.pid ]; then
  kill $(cat ~/arena/c3/live/server.pid) 2>/dev/null || true
  rm -f ~/arena/c3/live/server.pid
fi
pkill -f "arena/c3/live/app/src/index.ts" 2>/dev/null || true
docker ps -a --format '{{.Names}}' | grep '^c3-dev-' | xargs -r docker rm -f || true
docker stop c3-postgres >/dev/null 2>&1 || true
sleep 1
echo "=== RUNNING c3-* CONTAINERS ==="
docker ps --format '{{.Names}} {{.Status}}' | grep '^c3-' || echo "(none)"
echo "=== LISTENING SOCKETS (4300-4399) ==="
ss -tlnp | grep -E ':(43[0-9]{2})\b' || echo "(none)"
`.replace(/\r/g, ""),
  encoding: "utf8",
  timeout: 60_000,
}).trim();

fs.writeFileSync(path.join(EVIDENCE_DIR, "06-teardown-clean.txt"), out + "\n", "utf8");
console.log(out);
console.log("WROTE 06-teardown-clean.txt");
