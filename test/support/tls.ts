// Throwaway TLS for tests (C-01, A-20): a self-signed P-256 certificate for the given IPv4
// addresses (and localhost), built with Node's crypto alone, so it works the same on Windows, CI
// and Ubuntu without openssl or a new dependency. The key lives in memory or a disposable folder.
import { X509Certificate, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";

export interface TestCertificate {
  /** PEM certificate. */
  cert: Buffer;
  /** PEM PKCS#8 private key. */
  key: Buffer;
}

// Minimal DER (X.690) encoding: only what one certificate needs.
function der(tag: number, content: Buffer): Buffer {
  const n = content.length;
  const length = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, content]);
}
const seq = (...items: Buffer[]) => der(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => der(0x31, Buffer.concat(items));
const explicit = (n: number, item: Buffer) => der(0xa0 + n, item);
const octets = (content: Buffer) => der(0x04, content);
const bits = (content: Buffer) => der(0x03, Buffer.concat([Buffer.from([0]), content]));
const utf8 = (text: string) => der(0x0c, Buffer.from(text, "utf8"));

function integer(bytes: Buffer): Buffer {
  return der(0x02, (bytes[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
}

function oid(dotted: string): Buffer {
  const [a = 0, b = 0, ...rest] = dotted.split(".").map(Number);
  const out = [40 * a + b];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let v = arc >> 7; v > 0; v >>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return der(0x06, Buffer.from(out));
}

function utcTime(date: Date): Buffer {
  const two = (n: number) => String(n).padStart(2, "0");
  const text = `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(text, "ascii"));
}

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const DAY_MS = 24 * 60 * 60 * 1000;

/** A self-signed certificate valid for a week for `addresses` (default 127.0.0.1) and localhost. */
export function createTestCertificate(addresses: string[] = ["127.0.0.1"]): TestCertificate {
  for (const address of addresses) if (!isIPv4(address)) throw new TypeError(`not an IPv4 address: ${address}`);
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = seq(set(seq(oid("2.5.4.3"), utf8("archon-lite test"))));
  const serial = randomBytes(16);
  serial[0] = (serial[0] ?? 0) & 0x7f || 1;
  const now = Date.now();
  const altNames = seq(
    ...addresses.map((address) => der(0x87, Buffer.from(address.split(".").map(Number)))),
    der(0x82, Buffer.from("localhost", "ascii")),
  );
  const extensions = explicit(
    3,
    seq(
      seq(oid("2.5.29.17"), octets(altNames)),
      seq(oid("2.5.29.19"), der(0x01, Buffer.from([0xff])), octets(seq())),
    ),
  );
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256,
    name,
    seq(utcTime(new Date(now - DAY_MS)), utcTime(new Date(now + 7 * DAY_MS))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    extensions,
  );
  const certificate = seq(tbs, ECDSA_SHA256, bits(sign("sha256", tbs, privateKey)));
  const lines = certificate.toString("base64").match(/.{1,64}/g) ?? [];
  const cert = Buffer.from(`-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`, "ascii");
  // Parsing and verifying here proves the encoding before any server uses it.
  const parsed = new X509Certificate(cert);
  if (!parsed.verify(publicKey) || addresses.some((address) => parsed.checkIP(address) === undefined)) {
    throw new Error("the test certificate does not verify");
  }
  return { cert, key: Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })) };
}

/** Writes a new test certificate into `folder` (key 0600) and returns the two paths. */
export async function writeTestCertificate(folder: string, addresses?: string[]): Promise<{ certFile: string; keyFile: string; pair: TestCertificate }> {
  const pair = createTestCertificate(addresses);
  const certFile = join(folder, "tls-cert.pem");
  const keyFile = join(folder, "tls-key.pem");
  await writeFile(certFile, pair.cert);
  await writeFile(keyFile, pair.key, { mode: 0o600 });
  return { certFile, keyFile, pair };
}
