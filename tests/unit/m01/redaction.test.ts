import { describe, expect, it } from 'vitest';
import {
  WITHHELD_CONTENT_MARKER,
  createSafeLogger,
  escapeHtml,
  safeHtmlText,
  safeRedact,
  safeRedactRecord,
  type SafeLogEntry,
} from '../../../src/shared/index.js';

const FIVE_SECRET_PAYLOADS = [
  {
    name: 'github token',
    raw: 'token=ghp_1234567890abcdefghijklmnopqrstuvwx99',
    secret: 'ghp_1234567890abcdefghijklmnopqrstuvwx99',
  },
  {
    name: 'bearer authorization header',
    raw: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload.sig',
    secret: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload.sig',
  },
  {
    name: 'private key block',
    raw: [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCtestkeydata',
      '-----END PRIVATE KEY-----',
    ].join('\n'),
    secret: 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCtestkeydata',
  },
  {
    name: 'connection string password',
    raw: 'postgres://archon_app:SuperSecretPgPass123!@127.0.0.1:5432/archon_lite',
    secret: 'SuperSecretPgPass123!',
  },
  {
    name: 'cookie secret',
    raw: 'Cookie: __Host-archon_session=sess_secret_value_abcdef123456; Path=/; HttpOnly',
    secret: 'sess_secret_value_abcdef123456',
  },
] as const;

describe('M-01 check redaction: fail-closed output redaction', () => {
  it('redacts all five secret payload types across direct, log, and public error sinks', () => {
    const entries: string[] = [];
    const logger = createSafeLogger({ sink: (line) => entries.push(line) });

    for (const payload of FIVE_SECRET_PAYLOADS) {
      const redacted = safeRedact(payload.raw);
      expect(redacted.ok).toBe(true);
      expect(redacted.text).not.toContain(payload.secret);

      const safeHtml = safeHtmlText(payload.raw);
      expect(safeHtml).not.toContain(payload.secret);

      logger.error(payload.raw, { detail: payload.raw });
      const latestRaw = entries[entries.length - 1]!;
      expect(latestRaw).not.toContain(payload.secret);
      const latest = JSON.parse(latestRaw) as SafeLogEntry;
      expect(latest.event).not.toContain(payload.secret);
      expect(JSON.stringify(latest.fields)).not.toContain(payload.secret);
    }
  });

  it('fails closed when redaction throws and rejects any override attempt', () => {
    const secret = 'ghp_FailClosedSecretToken9876543210abcdef';
    const throwingRedactor = () => {
      throw new Error('simulated redactor crash');
    };

    const rawAttempt = safeRedact(secret, {
      redactor: throwingRedactor,
      ...({ allowUnredactedOnFailure: true, bypassRedaction: true } as Record<string, unknown>),
    });
    expect(rawAttempt.ok).toBe(false);
    expect(rawAttempt.text).toBe(WITHHELD_CONTENT_MARKER);
    expect(rawAttempt.text).not.toContain(secret);

    const recordAttempt = safeRedactRecord(
      { token: secret, nested: { header: `Authorization: Bearer ${secret}` } },
      { redactor: throwingRedactor },
    );
    expect(JSON.stringify(recordAttempt)).not.toContain(secret);
    expect(Object.values(recordAttempt).every((v) => v === WITHHELD_CONTENT_MARKER)).toBe(true);

    const entries: string[] = [];
    const logger = createSafeLogger({
      sink: (line) => entries.push(line),
      redactor: throwingRedactor,
    });
    logger.warn(`leaked ${secret}`, { secret });
    expect(entries).toHaveLength(1);
    const parsed = JSON.parse(entries[0]!) as SafeLogEntry;
    expect(parsed.event).toBe(WITHHELD_CONTENT_MARKER);
    expect(JSON.stringify(parsed.fields)).not.toContain(secret);

    const htmlErr = safeHtmlText(`db error: ${secret}`, {
      redactor: throwingRedactor,
    });
    expect(htmlErr).toBe(WITHHELD_CONTENT_MARKER);
    expect(htmlErr).not.toContain(secret);
  });

  it('escapes HTML markup after redaction so active content cannot render raw', () => {
    const malicious = '<script>alert("ghp_1234567890abcdefghijklmnopqrstuvwx99")</script>';
    const rendered = safeHtmlText(malicious);
    expect(rendered).not.toContain('<script>');
    expect(rendered).not.toContain('ghp_1234567890abcdefghijklmnopqrstuvwx99');
    expect(rendered).toContain('&lt;script&gt;');
    expect(escapeHtml(`"a" & 'b' <c>`)).toBe('&quot;a&quot; &amp; &#39;b&#39; &lt;c&gt;');
  });

  it('redacts multi-cookie headers, quoted Set-Cookie values, and top-level secret keys in structured records', () => {
    const multiCookie =
      'Cookie: __Host-archon_oauth_state=state_secret_111; __Host-archon_session=session_secret_222';
    const redactedMulti = safeRedact(multiCookie);
    expect(redactedMulti.ok).toBe(true);
    expect(redactedMulti.text).not.toContain('state_secret_111');
    expect(redactedMulti.text).not.toContain('session_secret_222');

    const quotedSetCookie = 'Set-Cookie: __Host-archon_session="quoted_session_secret_333"; HttpOnly';
    const redactedQuoted = safeRedact(quotedSetCookie);
    expect(redactedQuoted.ok).toBe(true);
    expect(redactedQuoted.text).not.toContain('quoted_session_secret_333');

    const record = safeRedactRecord({
      password: 'OpaquePgPassword444',
      client_secret: 'OpaqueClientSecret555',
      authorization: 'Bearer OpaqueBearer666',
      safeField: 'visible-value',
    });
    expect(JSON.stringify(record)).not.toContain('OpaquePgPassword444');
    expect(JSON.stringify(record)).not.toContain('OpaqueClientSecret555');
    expect(JSON.stringify(record)).not.toContain('OpaqueBearer666');
    expect(record.safeField).toBe('visible-value');
  });
});
