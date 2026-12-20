// C-06 Access on real temporary storage (A-12): the key file, token redemption and checks,
// persistent expiry, revocation by deletion, the server-wide attempt limit and what is on disk.
import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import {
  ATTEMPT_LIMIT,
  ATTEMPT_WINDOW_MS,
  AccessProblem,
  KEY_FILE,
  LOOPBACK_HOST,
  TOKENS_FILE,
  TOKEN_LIFETIME_MS,
  needsAccess,
  openAccess,
} from "../../src/access/access.ts";
import { testDataDir } from "../support/isolation.ts";

const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const ownerOnly = async (path: string) => {
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600, `${path} is mode 0600`);
};

function clock(start = 1_000_000) {
  const c = { at: start, now: () => c.at };
  return c;
}

async function tokenOf(result: unknown): Promise<string> {
  assert.ok(typeof result === "object" && result !== null && "token" in result && typeof result.token === "string", `a token, got ${String(result)}`);
  return result.token;
}

test("only 127.0.0.1 is loopback; every other address needs Access", () => {
  assert.equal(LOOPBACK_HOST, "127.0.0.1");
  assert.equal(needsAccess("127.0.0.1"), false);
  for (const host of ["192.168.1.55", "127.0.0.2", "10.0.0.1"]) assert.equal(needsAccess(host), true, host);
});

test("the first open creates a 32-byte base64url key, owner-only; later opens keep it", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const access = await openAccess({ dataDir: data.dir });
  assert.equal(access.keyFile, join(data.dir, KEY_FILE));
  const key = (await readFile(access.keyFile, "utf8")).trim();
  assert.match(key, BASE64URL_43);
  assert.equal(Buffer.from(key, "base64url").length, 32);
  await ownerOnly(access.keyFile);
  await assert.rejects(stat(join(data.dir, TOKENS_FILE)), { code: "ENOENT" }, "no tokens file before a sign-in");

  const again = await openAccess({ dataDir: data.dir });
  assert.equal((await readFile(again.keyFile, "utf8")).trim(), key, "the key is kept");
  assert.equal(typeof (await again.redeem(key)), "object");
});

test("an empty or unreadable key file stops Access with one line that holds no key", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const keyFile = join(data.dir, KEY_FILE);
  for (const empty of ["", " \n"]) {
    await writeFile(keyFile, empty);
    await assert.rejects(openAccess({ dataDir: data.dir }), (error: unknown) => {
      assert.ok(error instanceof AccessProblem);
      assert.equal(error.message, `archon-lite: the access key file ${keyFile} is empty. Delete it to create a new key.`);
      return true;
    });
  }
  await rm(keyFile);
  await mkdir(keyFile);
  await assert.rejects(openAccess({ dataDir: data.dir }), (error: unknown) => {
    assert.ok(error instanceof AccessProblem);
    assert.match(error.message, /^archon-lite: could not read the access key file .+ \(E[A-Z]+\)\. Fix it or delete it to create a new key\.$/);
    assert.equal(error.message.split("\n").length, 1);
    return true;
  });
});

test("the right key gives a 32-byte token; only its SHA-256 hash and expiry are on disk, owner-only", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const time = clock();
  const access = await openAccess({ dataDir: data.dir, now: time.now });
  const key = (await readFile(access.keyFile, "utf8")).trim();
  assert.equal(await access.redeem("not the key"), "wrong");
  assert.equal(await access.redeem(""), "wrong");
  const token = await tokenOf(await access.redeem(key));
  assert.match(token, BASE64URL_43);
  assert.equal(Buffer.from(token, "base64url").length, 32);
  assert.notEqual(token, key);

  const tokensFile = join(data.dir, TOKENS_FILE);
  const text = await readFile(tokensFile, "utf8");
  assert.ok(!text.includes(token) && !text.includes(key), "neither the token nor the key is on disk");
  assert.deepEqual(JSON.parse(text), {
    version: 1,
    tokens: [{ hash: createHash("sha256").update(token).digest("hex"), expires: time.at + TOKEN_LIFETIME_MS }],
  });
  await ownerOnly(tokensFile);

  assert.equal(await access.check(token), true);
  for (const other of [undefined, "", "x", key, `${token}x`, token.slice(0, 42) + (token.endsWith("A") ? "B" : "A")]) {
    assert.equal(await access.check(other), false, String(other));
  }
});

test("tokens survive a restart until they expire; deleting the tokens file signs everyone out", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const time = clock();
  const first = await openAccess({ dataDir: data.dir, now: time.now });
  const key = (await readFile(first.keyFile, "utf8")).trim();
  const one = await tokenOf(await first.redeem(key));
  time.at += 1000;
  const two = await tokenOf(await first.redeem(key));

  const restarted = await openAccess({ dataDir: data.dir, now: time.now });
  assert.equal(await restarted.check(one), true, "the first token after a restart");
  assert.equal(await restarted.check(two), true, "the second token after a restart");
  time.at += TOKEN_LIFETIME_MS - 1000;
  assert.equal(await restarted.check(one), false, "expired after 30 days");
  assert.equal(await restarted.check(two), true, "still valid until its own expiry");
  const three = await tokenOf(await restarted.redeem(key));
  const saved: unknown = JSON.parse(await readFile(join(data.dir, TOKENS_FILE), "utf8"));
  assert.ok(typeof saved === "object" && saved !== null && "tokens" in saved && Array.isArray(saved.tokens));
  assert.equal(saved.tokens.length, 2, "expired hashes are dropped on the next sign-in");

  await rm(join(data.dir, TOKENS_FILE));
  assert.equal(await restarted.check(two), false, "revoked by deletion");
  assert.equal(await restarted.check(three), false);
  await writeFile(join(data.dir, TOKENS_FILE), "{ not json");
  assert.equal(await restarted.check(three), false, "a damaged tokens file signs everyone out");
});

test("after ten wrong keys in a rolling minute, every attempt is limited until the window clears", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const time = clock();
  const access = await openAccess({ dataDir: data.dir, now: time.now });
  const key = (await readFile(access.keyFile, "utf8")).trim();
  const start = time.at;
  for (let i = 0; i < ATTEMPT_LIMIT; i++) {
    time.at = start + i * 1000;
    assert.equal(await access.redeem(`wrong ${i}`), "wrong", `attempt ${i + 1}`);
  }
  time.at = start + 9500;
  assert.equal(await access.redeem(key), "limited", "even the right key");
  assert.equal(await access.redeem("wrong again"), "limited");
  time.at = start + ATTEMPT_WINDOW_MS - 1;
  assert.equal(await access.redeem(key), "limited", "still inside the window of the first wrong key");
  time.at = start + ATTEMPT_WINDOW_MS + 1;
  await tokenOf(await access.redeem(key));
  assert.equal(await access.redeem("wrong 11"), "wrong", "one slot freed by the rolling window");
  assert.equal(await access.redeem(key), "limited", "full again");
});

test("the key is compared in constant time over equal-length digests", async () => {
  const source = await readFile(new URL("../../src/access/access.ts", import.meta.url), "utf8");
  assert.match(source, /import \{[^}]*\btimingSafeEqual\b[^}]*\} from "node:crypto"/);
  assert.match(source, /const rightKey = \(key: string\) => timingSafeEqual\(sha256\(key\), keyHash\);/);
  assert.ok(!/[=!]==\s*key\b|\bkey\s*[=!]==\s*[^"\s]/.test(source), "no plain comparison of keys");
});
