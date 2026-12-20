import assert from "node:assert/strict";
import test from "node:test";
import {
  REDACTED_MARKER,
  REDACTION_WITHHELD_MARKER,
  RedactionError,
  createRedactor,
  createStreamingRedactor,
  formatSafeErrorForLog,
  redactForDisplay,
  redactForLog,
  redactForStorage,
  redactText,
} from "../../src/redaction/index.ts";

test("C-07 redacts every required secret family to [REDACTED]", () => {
  const cases: Array<{ name: string; input: string; secretFragment: string }> = [
    {
      name: "GitHub ghp_ token",
      input: "token is ghp_1234567890abcdefghijklmnop ok",
      secretFragment: "ghp_1234567890",
    },
    {
      name: "GitHub gho_ token",
      input: "oauth gho_abcdef1234567890xyz",
      secretFragment: "gho_abcdef1234",
    },
    {
      name: "GitHub ghu_/ghs_/ghr_ tokens",
      input: "u=ghu_1111111111 s=ghs_2222222222 r=ghr_3333333333",
      secretFragment: "ghs_2222222222",
    },
    {
      name: "GitHub fine-grained PAT",
      input: "pat github_pat_11ABCDEF0123456789_xyz987654321",
      secretFragment: "github_pat_11ABCDEF",
    },
    {
      name: "Bearer token",
      input: "Authorization: Bearer my.secret.bearer-token_12345",
      secretFragment: "my.secret.bearer",
    },
    {
      name: "JWT",
      input:
        "jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c end",
      secretFragment: "eyJhbGciOiJIUzI1NiIs",
    },
    {
      name: "AWS access key ID",
      input: "aws AKIAIOSFODNN7EXAMPLE here",
      secretFragment: "AKIAIOSFODNN7EXAMPLE",
    },
    {
      name: "API key sk-proj-",
      input: "openai sk-proj-abcdefghijklmnop1234567890 ok",
      secretFragment: "sk-proj-abcdefgh",
    },
    {
      name: "PEM private key block",
      input:
        "key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890\n-----END RSA PRIVATE KEY-----\ndone",
      secretFragment: "MIIEowIBAAKCAQEA",
    },
    {
      name: "Credentialed PostgreSQL URL",
      input: "connect postgres://archon:super_secret_pw@127.0.0.1:4332/mydb failed",
      secretFragment: "super_secret_pw",
    },
    {
      name: "Key-value token=/secret=/api_key=",
      input: 'config token=abc123456 secret="top secret val" api_key: xyz987654',
      secretFragment: "top secret val",
    },
  ];

  for (const c of cases) {
    for (const fn of [redactText, redactForStorage, redactForLog, redactForDisplay]) {
      const out = fn(c.input);
      assert.doesNotMatch(
        out,
        new RegExp(c.secretFragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        `${c.name} leaked secret fragment`,
      );
      assert.ok(out.includes(REDACTED_MARKER), `${c.name} did not include ${REDACTED_MARKER}`);
    }
  }

  // Non-secret prose is preserved intact
  const benign = "Alice decided to use PostgreSQL 16 for shared memory and sessions.";
  assert.equal(redactText(benign), benign);
});

test("C-07 fails closed: RedactionError for storage/log/text and withheld marker for display", () => {
  const failingRedactor = createRedactor({
    transform: () => {
      throw new Error("simulated redaction engine crash with raw_secret_999");
    },
  });

  assert.throws(
    () => failingRedactor.redactText("ghp_1234567890abcdef"),
    (err: unknown) => {
      assert.ok(err instanceof RedactionError);
      assert.doesNotMatch(err.message, /raw_secret_999|ghp_1234567890/);
      return true;
    },
  );
  assert.throws(() => failingRedactor.redactForStorage("secret=abc"), RedactionError);
  assert.throws(() => failingRedactor.redactForLog("Bearer xyz1234"), RedactionError);
  assert.equal(
    failingRedactor.redactForDisplay("secret=abc"),
    REDACTION_WITHHELD_MARKER,
  );

  // Non-string runtime inputs also fail closed
  assert.throws(() => redactForStorage(null as unknown as string), RedactionError);
  assert.equal(redactForDisplay(undefined as unknown as string), REDACTION_WITHHELD_MARKER);

  // Safe error formatting never leaks raw message when redaction fails
  const safe = formatSafeErrorForLog(
    new Error("postgres://u:super_pw@host/db"),
    "Safe fallback",
    failingRedactor,
  );
  assert.equal(safe, "Safe fallback");
});

test("createStreamingRedactor prevents split-delta secret leakage across chunk boundaries and interruptions", () => {
  // Split GitHub token across 3 chunks
  const sr1 = createStreamingRedactor();
  const emitted1: string[] = [];
  for (const chunk of ["Use ", "ghp_1234", "567890", "abcdef ", "safely."]) {
    const out = sr1.push(chunk);
    if (out.length > 0) {
      emitted1.push(out);
    }
  }
  const tail1 = sr1.flush();
  if (tail1.length > 0) {
    emitted1.push(tail1);
  }
  for (const piece of emitted1) {
    assert.doesNotMatch(piece, /ghp_1234|567890|abcdef/);
  }
  assert.equal(emitted1.join(""), "Use [REDACTED] safely.");

  // Split Bearer token + split DB URL
  const sr2 = createStreamingRedactor();
  const emitted2: string[] = [];
  for (const chunk of [
    "Auth Bear",
    "er ",
    "super_secret_",
    "bearer_val ",
    "and postgres://ad",
    "min:pass_999@127.0.0.1:4332/db",
  ]) {
    const out = sr2.push(chunk);
    if (out.length > 0) {
      emitted2.push(out);
    }
  }
  const tail2 = sr2.flush();
  if (tail2.length > 0) {
    emitted2.push(tail2);
  }
  for (const piece of emitted2) {
    assert.doesNotMatch(piece, /super_secret|bearer_val|pass_999/);
  }
  assert.equal(emitted2.join(""), "Auth [REDACTED] and [REDACTED]");

  // Interrupted stream mid-PEM key (no END marker before abort/flush)
  const sr3 = createStreamingRedactor();
  const emitted3: string[] = [];
  for (const chunk of ["Start\n-----BEGIN RSA ", "PRIVATE KEY-----\nMIIEowIBAAKCAQEA"]) {
    const out = sr3.push(chunk);
    if (out.length > 0) {
      emitted3.push(out);
    }
  }
  const tail3 = sr3.flush();
  if (tail3.length > 0) {
    emitted3.push(tail3);
  }
  for (const piece of emitted3) {
    assert.doesNotMatch(piece, /MIIEowIBAAKCAQEA/);
  }
  assert.equal(emitted3.join(""), "Start\n[REDACTED]");
});
