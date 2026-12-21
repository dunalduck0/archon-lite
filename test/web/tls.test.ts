import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestApp, signInTestMember } from "../helpers/test-app.ts";
import { createApp, resolveServerConfigFromEnv } from "../../src/index.ts";
import { InvalidTlsConfigError } from "../../src/web/index.ts";

interface EphemeralCert {
  readonly dir: string;
  readonly certPath: string;
  readonly keyPath: string;
  readonly certPem: string;
  readonly keyPem: string;
}

function generateSelfSignedCert(ip = "127.0.0.1"): EphemeralCert {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-tls-test-"));
  const certPath = path.join(dir, "server.crt");
  const keyPath = path.join(dir, "server.key");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      `/CN=${ip}`,
      "-addext",
      `subjectAltName=IP:${ip}`,
    ],
    { stdio: "pipe" },
  );
  return {
    dir,
    certPath,
    keyPath,
    certPem: fs.readFileSync(certPath, "utf8"),
    keyPem: fs.readFileSync(keyPath, "utf8"),
  };
}

interface SimpleResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

function httpsRequest(
  urlStr: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly ca: string;
  },
): Promise<SimpleResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: options.method ?? "GET",
        headers: options.headers,
        ca: options.ca,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function getSetCookies(headers: Record<string, string | string[] | undefined>): string[] {
  const raw = headers["set-cookie"];
  if (raw === undefined) {
    return [];
  }
  return Array.isArray(raw) ? raw : [raw];
}

test("TLS multiplexes more than six authenticated SSE subscriptions over HTTP/2", { timeout: 15_000 }, async () => {
  const cert = generateSelfSignedCert();
  const app = createTestApp({ env: {
    HOST: "127.0.0.1", PORT: "0", ARCHON_TLS_CERT: cert.certPath, ARCHON_TLS_KEY: cert.keyPath,
  } });
  const address = await app.start();
  const client = http2.connect(address.url, { ca: cert.certPem });
  const streams: http2.ClientHttp2Stream[] = [];
  try {
    const signedIn = await signInTestMember(app.identity, "1001");
    const created = await new Promise<{ status: number; body: string; location: string }>((resolve, reject) => {
      const request = client.request({
        ":method": "POST", ":path": "/sessions", cookie: signedIn.cookie,
        "content-type": "application/json", accept: "application/json", origin: address.url,
      });
      let status = 0;
      let body = "";
      let location = "";
      request.setEncoding("utf8");
      request.on("response", (headers) => { status = Number(headers[":status"]); location = String(headers.location ?? ""); });
      request.on("data", (chunk: string) => { body += chunk; });
      request.on("error", reject);
      request.on("end", () => resolve({ status, body, location }));
      request.end(JSON.stringify({ title: "HTTP/2 create", csrfToken: signedIn.csrfToken }));
    });
    assert.equal(created.status, 303, created.body);
    assert.match(created.location, /^\/sessions\/[a-z0-9-]+$/);
    const session = await app.sessions.createSession({ githubId: "1001", login: "alice" }, { title: "Many open tabs" });
    await Promise.all(Array.from({ length: 8 }, () => new Promise<void>((resolve, reject) => {
      const request = client.request({ ":path": `/sessions/${session.id}/events`, cookie: signedIn.cookie });
      streams.push(request);
      let body = "";
      request.setEncoding("utf8");
      request.setTimeout(5_000, () => reject(new Error("An SSE subscription was stuck behind the browser connection limit")));
      request.on("error", reject);
      request.on("response", (headers) => {
        if (headers[":status"] !== 200) reject(new Error(`Unexpected SSE status ${headers[":status"]}`));
      });
      request.on("data", (chunk: string) => {
        body += chunk;
        if (body.includes("event: session.snapshot")) {
          request.setTimeout(0);
          resolve();
        }
      });
      request.end();
    })));
    assert.equal(client.alpnProtocol, "h2");
    assert.equal(streams.length, 8);
  } finally {
    for (const stream of streams) stream.close();
    client.destroy();
    await app.stop();
    fs.rmSync(cert.dir, { recursive: true, force: true });
  }
});

test("TLS config: optional HTTPS startup with self-signed cert sets Secure cookies on logout while plain loopback HTTP omits Secure", async () => {
  const cert = generateSelfSignedCert("127.0.0.1");

  // 1. Plain loopback HTTP omits Secure attribute
  const httpApp = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
    },
  });
  const httpAddr = await httpApp.start();
  try {
    assert.ok(httpAddr.url.startsWith("http://127.0.0.1:"), `Expected http URL, got ${httpAddr.url}`);
    const httpSignedIn = await signInTestMember(httpApp.identity, "1001");
    const logoutRes = await fetch(`${httpAddr.url}/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: httpSignedIn.cookie,
      },
      body: JSON.stringify({ csrfToken: httpSignedIn.csrfToken }),
    });
    assert.equal(logoutRes.status, 200);
    const clearCookie = logoutRes.headers.get("set-cookie") ?? "";
    assert.equal(/;\s*Secure\b/i.test(clearCookie), false, "Plain HTTP clear cookie must omit Secure attribute");
  } finally {
    await httpApp.stop();
  }

  // 2. HTTPS with ARCHON_TLS_CERT + ARCHON_TLS_KEY serves TLS and sets Secure cookies
  const httpsApp = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_TLS_CERT: cert.certPath,
      ARCHON_TLS_KEY: cert.keyPath,
    },
  });
  const httpsAddr = await httpsApp.start();
  try {
    assert.ok(httpsAddr.url.startsWith("https://127.0.0.1:"), `Expected https URL, got ${httpsAddr.url}`);

    const loginPage = await httpsRequest(`${httpsAddr.url}/login`, { ca: cert.certPem });
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.body, /Sign in/i);

    const httpsSignedIn = await signInTestMember(httpsApp.identity, "1001");
    const csrfToken = httpsSignedIn.csrfToken;
    const cookiePair = httpsSignedIn.cookie;

    // Authenticated GET / over HTTPS succeeds
    const homeRes = await httpsRequest(`${httpsAddr.url}/`, {
      headers: { Cookie: cookiePair },
      ca: cert.certPem,
    });
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.body, /Sessions/);

    // Invalid CSRF on POST /logout over HTTPS is denied
    const badLogout = await httpsRequest(`${httpsAddr.url}/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: cookiePair,
      },
      body: JSON.stringify({ csrfToken: "wrong-csrf-token" }),
      ca: cert.certPem,
    });
    assert.equal(badLogout.status, 403);

    // Valid CSRF on POST /logout over HTTPS clears cookie WITH Secure attribute
    const goodLogout = await httpsRequest(`${httpsAddr.url}/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: cookiePair,
      },
      body: JSON.stringify({ csrfToken }),
      ca: cert.certPem,
    });
    assert.equal(goodLogout.status, 200);
    const clearCookies = getSetCookies(goodLogout.headers);
    assert.equal(clearCookies.length, 1);
    assert.match(clearCookies[0]!, /;\s*Secure\b/i, "HTTPS clear cookie must include Secure attribute");
    assert.match(clearCookies[0]!, /Max-Age=0/i);

    // Plain HTTP client against the HTTPS port must fail (no plaintext downgrade)
    await assert.rejects(() => fetch(`http://127.0.0.1:${httpsAddr.port}/login`));
  } finally {
    await httpsApp.stop();
    fs.rmSync(cert.dir, { recursive: true, force: true });
  }
});

test("TLS config: fail-fast on partial, unreadable, corrupt, or mismatched cert/key without downgrade or key disclosure", async () => {
  const cert1 = generateSelfSignedCert("127.0.0.1");
  const cert2 = generateSelfSignedCert("127.0.0.1");
  const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-tls-bad-"));
  const corruptKeyPath = path.join(corruptDir, "bad.key");
  const keySecretSentinel = "SYNTHETIC_PRIVATE_KEY_MATERIAL_DO_NOT_LEAK_987654";
  fs.writeFileSync(
    corruptKeyPath,
    `-----BEGIN PRIVATE KEY-----\n${keySecretSentinel}\n-----END PRIVATE KEY-----\n`,
    "utf8",
  );

  try {
    // 1. Only ARCHON_TLS_CERT provided -> fail fast
    assert.throws(
      () =>
        resolveServerConfigFromEnv({
          HOST: "127.0.0.1",
          PORT: "0",
          ARCHON_TLS_CERT: cert1.certPath,
        }),
      InvalidTlsConfigError,
    );

    // 2. Only ARCHON_TLS_KEY provided -> fail fast
    assert.throws(
      () =>
        resolveServerConfigFromEnv({
          HOST: "127.0.0.1",
          PORT: "0",
          ARCHON_TLS_KEY: cert1.keyPath,
        }),
      InvalidTlsConfigError,
    );

    // 3. Unreadable / missing cert or key file -> fail fast
    assert.throws(
      () =>
        createTestApp({
          env: {
            HOST: "127.0.0.1",
            PORT: "0",
            ARCHON_TLS_CERT: path.join(corruptDir, "does-not-exist.crt"),
            ARCHON_TLS_KEY: cert1.keyPath,
          },
        }),
      InvalidTlsConfigError,
    );

    assert.throws(
      () =>
        createTestApp({
          env: {
            HOST: "127.0.0.1",
            PORT: "0",
            ARCHON_TLS_CERT: cert1.certPath,
            ARCHON_TLS_KEY: path.join(corruptDir, "does-not-exist.key"),
          },
        }),
      InvalidTlsConfigError,
    );

    // 4. Corrupt key material -> fail fast and never disclose key bytes
    let corruptError: unknown;
    try {
      const app = createTestApp({
        env: {
          HOST: "127.0.0.1",
          PORT: "0",
          ARCHON_TLS_CERT: cert1.certPath,
          ARCHON_TLS_KEY: corruptKeyPath,
        },
      });
      try {
        await app.start();
      } finally {
        await app.stop();
      }
    } catch (err) {
      corruptError = err;
    }
    assert.ok(corruptError instanceof InvalidTlsConfigError, `Expected InvalidTlsConfigError, got ${String(corruptError)}`);
    assert.equal(
      String(corruptError).includes(keySecretSentinel),
      false,
      "TLS error message must never disclose private key material",
    );

    // 5. Mismatched cert and key -> fail fast without listening
    let mismatchError: unknown;
    try {
      const app = createTestApp({
        env: {
          HOST: "127.0.0.1",
          PORT: "0",
          ARCHON_TLS_CERT: cert1.certPath,
          ARCHON_TLS_KEY: cert2.keyPath,
        },
      });
      try {
        await app.start();
      } finally {
        await app.stop();
      }
    } catch (err) {
      mismatchError = err;
    }
    assert.ok(mismatchError instanceof InvalidTlsConfigError, `Expected InvalidTlsConfigError, got ${String(mismatchError)}`);
  } finally {
    fs.rmSync(cert1.dir, { recursive: true, force: true });
    fs.rmSync(cert2.dir, { recursive: true, force: true });
    fs.rmSync(corruptDir, { recursive: true, force: true });
  }
});
