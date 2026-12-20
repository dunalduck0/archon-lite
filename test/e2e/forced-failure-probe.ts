import { runWithE2eHarness } from "./harness.ts";

const requestedPort = process.env.E2E_FORCE_FAIL_PORT
  ? Number.parseInt(process.env.E2E_FORCE_FAIL_PORT, 10)
  : undefined;

await runWithE2eHarness(
  async ({ page, url }) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    throw new Error("FORCED_E2E_HARNESS_FAILURE");
  },
  {
    port: requestedPort,
    onReady: ({ port, profileDir }) => {
      process.stdout.write(`PROBE_INFO=${JSON.stringify({ port, profileDir })}\n`);
    },
  },
);
