import { ValidationError } from './errors.js';

export type SessionId = string & { readonly __brand: 'SessionId' };
export type GithubUserId = number & { readonly __brand: 'GithubUserId' };
export type GithubRepoId = number & { readonly __brand: 'GithubRepoId' };

export type CapabilityAudience = 'archon-postgres-mcp' | 'archon-memory-mcp';
export type ReviewerRole = 'code-reviewer' | 'security-reviewer';
export type ReviewVerdict = 'APPROVE' | 'APPROVE_WITH_NOTES' | 'REQUEST_CHANGES' | 'BLOCK';
export type ReviewFindingSeverity = 'critical' | 'high' | 'medium' | 'low';

export type PrReadinessState =
  | 'pending'
  | 'blocked'
  | 'unknown'
  | 'no_checks_reported'
  | 'github_reports_ready';

export type EmbeddingState = 'pending' | 'embedded' | 'skipped_unattributed' | 'failed';
export type SemanticStatus = 'ready' | 'indexing' | 'degraded';

export interface GenerationLease {
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly holderUserId: GithubUserId;
  readonly acquiredAt: string;
}

export interface CapabilityTokenClaims {
  readonly actorUserId: GithubUserId;
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly audience: CapabilityAudience;
  readonly allowedOps: readonly string[];
  readonly expiresAt: string;
}

export interface ReviewInputManifest {
  readonly manifestId: string;
  readonly sessionId: SessionId;
  readonly githubHost: string;
  readonly githubRepoId: GithubRepoId;
  readonly sourceRef: string;
  readonly targetRef: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly mergeBaseSha: string;
  readonly bundleSha256: string;
  readonly diffSha256: string;
  readonly changedFilesManifestSha256: string;
  readonly changedFiles: readonly string[];
  readonly policyVersion: string;
  readonly reviewerPromptVersions: {
    readonly codeReviewer: string;
    readonly securityReviewer: string;
  };
  readonly requestedModels: {
    readonly codeReviewer: string;
    readonly securityReviewer: string;
  };
  readonly actorUserId: GithubUserId;
  readonly generation: number;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ReviewFinding {
  readonly severity: ReviewFindingSeverity;
  readonly title: string;
  readonly file: string;
  readonly line?: number;
  readonly summary: string;
  readonly remediation?: string;
}

export interface ReviewerAttestation {
  readonly manifestId: string;
  readonly role: ReviewerRole;
  readonly promptVersion: string;
  readonly modelId: string;
  readonly verdict: ReviewVerdict;
  readonly findings: readonly ReviewFinding[];
  readonly completedAt: string;
}

export interface PatchEditRequest {
  readonly path: string;
  readonly expectedContentHash: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly replacementText: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIT_SHA_REGEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const OP_NAME_REGEX = /^[a-z][a-z0-9_]{1,63}$/;
const STRICT_ISO_8601_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const GITHUB_HOST_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost$/i;
const GIT_REF_REGEX = /^refs\/[A-Za-z0-9._/-]+$/;

const CAPABILITY_AUDIENCES = new Set<CapabilityAudience>([
  'archon-postgres-mcp',
  'archon-memory-mcp',
]);
const REVIEWER_ROLES = new Set<ReviewerRole>(['code-reviewer', 'security-reviewer']);
const REVIEW_VERDICTS = new Set<ReviewVerdict>([
  'APPROVE',
  'APPROVE_WITH_NOTES',
  'REQUEST_CHANGES',
  'BLOCK',
]);
const REVIEW_SEVERITIES = new Set<ReviewFindingSeverity>([
  'critical',
  'high',
  'medium',
  'low',
]);
const PR_READINESS_STATES = new Set<PrReadinessState>([
  'pending',
  'blocked',
  'unknown',
  'no_checks_reported',
  'github_reports_ready',
]);
const EMBEDDING_STATES = new Set<EmbeddingState>([
  'pending',
  'embedded',
  'skipped_unattributed',
  'failed',
]);
const SEMANTIC_STATUSES = new Set<SemanticStatus>(['ready', 'indexing', 'degraded']);

function assertRecord(input: unknown, label: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ValidationError(`${label} must be a non-null plain object.`);
  }
  return input as Record<string, unknown>;
}

function assertNonEmptyString(input: unknown, label: string): string {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new ValidationError(`${label} must be a non-empty string.`);
  }
  return input.trim();
}

function assertIsoTimestamp(input: unknown, label: string): string {
  const value = assertNonEmptyString(input, label);
  const match = STRICT_ISO_8601_TZ_REGEX.exec(value);
  if (!match) {
    throw new ValidationError(
      `${label} must be a strict ISO-8601 timestamp with an explicit Z or ±HH:MM timezone offset.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new ValidationError(`${label} contains an out-of-range ISO-8601 date or time component.`);
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ValidationError(`${label} is not a valid calendar date.`);
  }
  if (Number.isNaN(Date.parse(value))) {
    throw new ValidationError(`${label} must be a valid ISO-8601 timestamp.`);
  }
  return value;
}

function assertGitRef(input: unknown, label: string): string {
  const value = assertNonEmptyString(input, label);
  if (
    !GIT_REF_REGEX.test(value) ||
    value.includes('..') ||
    value.includes('//') ||
    value.endsWith('/') ||
    value.endsWith('.lock')
  ) {
    throw new ValidationError(`${label} must be a valid canonical Git ref (e.g. "refs/heads/...").`);
  }
  return value;
}

function assertGithubHost(input: unknown, label: string): string {
  const value = assertNonEmptyString(input, label).toLowerCase();
  if (!GITHUB_HOST_REGEX.test(value)) {
    throw new ValidationError(`${label} must be a valid GitHub hostname (e.g. "github.com").`);
  }
  return value;
}

function assertSafeRelativeRepoPath(input: unknown, label: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new ValidationError(`${label} must be a non-empty relative path.`);
  }
  if (
    input.includes('\0') ||
    input.startsWith('/') ||
    input.startsWith('\\') ||
    /^[A-Za-z]:/.test(input) ||
    input.includes('\\')
  ) {
    throw new ValidationError(`${label} must be a normalized relative POSIX path.`);
  }
  const segments = input.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new ValidationError(
        `${label} contains forbidden traversal or empty segment ("${input}").`,
      );
    }
  }
  return input;
}

export function parseSessionId(input: unknown): SessionId {
  if (typeof input !== 'string' || !UUID_REGEX.test(input)) {
    throw new ValidationError('SessionId must be a valid UUID.');
  }
  return input.toLowerCase() as SessionId;
}

export function parseGithubUserId(input: unknown): GithubUserId {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) {
    throw new ValidationError('GithubUserId must be a positive safe integer.');
  }
  return input as GithubUserId;
}

export function parseGithubRepoId(input: unknown): GithubRepoId {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) {
    throw new ValidationError('GithubRepoId must be a positive safe integer.');
  }
  return input as GithubRepoId;
}

export function parseGenerationLease(input: unknown): GenerationLease {
  const obj = assertRecord(input, 'GenerationLease');
  const sessionId = parseSessionId(obj.sessionId);
  if (
    typeof obj.generation !== 'number' ||
    !Number.isSafeInteger(obj.generation) ||
    obj.generation < 0
  ) {
    throw new ValidationError('GenerationLease.generation must be a non-negative safe integer.');
  }
  const holderUserId = parseGithubUserId(obj.holderUserId);
  const acquiredAt = assertIsoTimestamp(obj.acquiredAt, 'GenerationLease.acquiredAt');
  return {
    sessionId,
    generation: obj.generation,
    holderUserId,
    acquiredAt,
  };
}

export function parseCapabilityTokenClaims(input: unknown): CapabilityTokenClaims {
  const obj = assertRecord(input, 'CapabilityTokenClaims');
  const actorUserId = parseGithubUserId(obj.actorUserId);
  const sessionId = parseSessionId(obj.sessionId);
  if (
    typeof obj.generation !== 'number' ||
    !Number.isSafeInteger(obj.generation) ||
    obj.generation < 0
  ) {
    throw new ValidationError(
      'CapabilityTokenClaims.generation must be a non-negative safe integer.',
    );
  }
  if (
    typeof obj.audience !== 'string' ||
    !CAPABILITY_AUDIENCES.has(obj.audience as CapabilityAudience)
  ) {
    throw new ValidationError(
      'CapabilityTokenClaims.audience must be "archon-postgres-mcp" or "archon-memory-mcp".',
    );
  }
  if (!Array.isArray(obj.allowedOps) || obj.allowedOps.length === 0) {
    throw new ValidationError('CapabilityTokenClaims.allowedOps must be a non-empty string array.');
  }
  const allowedOps: string[] = [];
  for (const op of obj.allowedOps) {
    if (typeof op !== 'string' || !OP_NAME_REGEX.test(op)) {
      throw new ValidationError(`Invalid capability operation name: ${String(op)}`);
    }
    allowedOps.push(op);
  }
  const expiresAt = assertIsoTimestamp(obj.expiresAt, 'CapabilityTokenClaims.expiresAt');

  return {
    actorUserId,
    sessionId,
    generation: obj.generation,
    audience: obj.audience as CapabilityAudience,
    allowedOps,
    expiresAt,
  };
}

export function parseReviewInputManifest(input: unknown): ReviewInputManifest {
  const obj = assertRecord(input, 'ReviewInputManifest');
  if (typeof obj.manifestId !== 'string' || !UUID_REGEX.test(obj.manifestId)) {
    throw new ValidationError('ReviewInputManifest.manifestId must be a valid UUID.');
  }
  const sessionId = parseSessionId(obj.sessionId);
  const githubHost = assertGithubHost(obj.githubHost, 'ReviewInputManifest.githubHost');
  const githubRepoId = parseGithubRepoId(obj.githubRepoId);
  const sourceRef = assertGitRef(obj.sourceRef, 'ReviewInputManifest.sourceRef');
  const targetRef = assertGitRef(obj.targetRef, 'ReviewInputManifest.targetRef');
  if (typeof obj.baseSha !== 'string' || !GIT_SHA_REGEX.test(obj.baseSha)) {
    throw new ValidationError('ReviewInputManifest.baseSha must be a 40- or 64-hex Git SHA.');
  }
  if (typeof obj.headSha !== 'string' || !GIT_SHA_REGEX.test(obj.headSha)) {
    throw new ValidationError('ReviewInputManifest.headSha must be a 40- or 64-hex Git SHA.');
  }
  if (typeof obj.mergeBaseSha !== 'string' || !GIT_SHA_REGEX.test(obj.mergeBaseSha)) {
    throw new ValidationError('ReviewInputManifest.mergeBaseSha must be a 40- or 64-hex Git SHA.');
  }
  if (typeof obj.bundleSha256 !== 'string' || !SHA256_HEX_REGEX.test(obj.bundleSha256)) {
    throw new ValidationError('ReviewInputManifest.bundleSha256 must be a 64-hex SHA-256 digest.');
  }
  if (typeof obj.diffSha256 !== 'string' || !SHA256_HEX_REGEX.test(obj.diffSha256)) {
    throw new ValidationError('ReviewInputManifest.diffSha256 must be a 64-hex SHA-256 digest.');
  }
  if (
    typeof obj.changedFilesManifestSha256 !== 'string' ||
    !SHA256_HEX_REGEX.test(obj.changedFilesManifestSha256)
  ) {
    throw new ValidationError(
      'ReviewInputManifest.changedFilesManifestSha256 must be a 64-hex SHA-256 digest.',
    );
  }
  if (!Array.isArray(obj.changedFiles)) {
    throw new ValidationError('ReviewInputManifest.changedFiles must be an array of paths.');
  }
  const changedFiles = obj.changedFiles.map((file, idx) =>
    assertSafeRelativeRepoPath(file, `ReviewInputManifest.changedFiles[${idx}]`),
  );

  const policyVersion = assertNonEmptyString(obj.policyVersion, 'ReviewInputManifest.policyVersion');
  const versions = assertRecord(
    obj.reviewerPromptVersions,
    'ReviewInputManifest.reviewerPromptVersions',
  );
  const codeReviewer = assertNonEmptyString(
    versions.codeReviewer,
    'ReviewInputManifest.reviewerPromptVersions.codeReviewer',
  );
  const securityReviewer = assertNonEmptyString(
    versions.securityReviewer,
    'ReviewInputManifest.reviewerPromptVersions.securityReviewer',
  );

  const models = assertRecord(obj.requestedModels, 'ReviewInputManifest.requestedModels');
  const codeReviewerModel = assertNonEmptyString(
    models.codeReviewer,
    'ReviewInputManifest.requestedModels.codeReviewer',
  );
  const securityReviewerModel = assertNonEmptyString(
    models.securityReviewer,
    'ReviewInputManifest.requestedModels.securityReviewer',
  );

  const actorUserId = parseGithubUserId(obj.actorUserId);
  if (
    typeof obj.generation !== 'number' ||
    !Number.isSafeInteger(obj.generation) ||
    obj.generation < 0
  ) {
    throw new ValidationError('ReviewInputManifest.generation must be a non-negative safe integer.');
  }
  const createdAt = assertIsoTimestamp(obj.createdAt, 'ReviewInputManifest.createdAt');
  const expiresAt = assertIsoTimestamp(obj.expiresAt, 'ReviewInputManifest.expiresAt');
  if (Date.parse(expiresAt) <= Date.parse(createdAt)) {
    throw new ValidationError('ReviewInputManifest.expiresAt must be strictly after createdAt.');
  }

  return {
    manifestId: obj.manifestId.toLowerCase(),
    sessionId,
    githubHost,
    githubRepoId,
    sourceRef,
    targetRef,
    baseSha: obj.baseSha.toLowerCase(),
    headSha: obj.headSha.toLowerCase(),
    mergeBaseSha: obj.mergeBaseSha.toLowerCase(),
    bundleSha256: obj.bundleSha256.toLowerCase(),
    diffSha256: obj.diffSha256.toLowerCase(),
    changedFilesManifestSha256: obj.changedFilesManifestSha256.toLowerCase(),
    changedFiles,
    policyVersion,
    reviewerPromptVersions: {
      codeReviewer,
      securityReviewer,
    },
    requestedModels: {
      codeReviewer: codeReviewerModel,
      securityReviewer: securityReviewerModel,
    },
    actorUserId,
    generation: obj.generation,
    createdAt,
    expiresAt,
  };
}

export function parseReviewerAttestation(input: unknown): ReviewerAttestation {
  const obj = assertRecord(input, 'ReviewerAttestation');
  if (typeof obj.manifestId !== 'string' || !UUID_REGEX.test(obj.manifestId)) {
    throw new ValidationError('ReviewerAttestation.manifestId must be a valid UUID.');
  }
  if (typeof obj.role !== 'string' || !REVIEWER_ROLES.has(obj.role as ReviewerRole)) {
    throw new ValidationError(
      'ReviewerAttestation.role must be "code-reviewer" or "security-reviewer".',
    );
  }
  const promptVersion = assertNonEmptyString(
    obj.promptVersion,
    'ReviewerAttestation.promptVersion',
  );
  const modelId = assertNonEmptyString(obj.modelId, 'ReviewerAttestation.modelId');
  if (typeof obj.verdict !== 'string' || !REVIEW_VERDICTS.has(obj.verdict as ReviewVerdict)) {
    throw new ValidationError(
      'ReviewerAttestation.verdict must be APPROVE, APPROVE_WITH_NOTES, REQUEST_CHANGES, or BLOCK.',
    );
  }
  if (!Array.isArray(obj.findings)) {
    throw new ValidationError('ReviewerAttestation.findings must be an array.');
  }
  const findings: ReviewFinding[] = obj.findings.map((item, idx) => {
    const rec = assertRecord(item, `ReviewerAttestation.findings[${idx}]`);
    if (
      typeof rec.severity !== 'string' ||
      !REVIEW_SEVERITIES.has(rec.severity as ReviewFindingSeverity)
    ) {
      throw new ValidationError(
        `ReviewerAttestation.findings[${idx}].severity must be critical, high, medium, or low.`,
      );
    }
    const title = assertNonEmptyString(rec.title, `ReviewerAttestation.findings[${idx}].title`);
    const file = assertSafeRelativeRepoPath(
      rec.file,
      `ReviewerAttestation.findings[${idx}].file`,
    );
    const summary = assertNonEmptyString(
      rec.summary,
      `ReviewerAttestation.findings[${idx}].summary`,
    );
    let line: number | undefined;
    if (rec.line !== undefined) {
      if (typeof rec.line !== 'number' || !Number.isSafeInteger(rec.line) || rec.line < 1) {
        throw new ValidationError(
          `ReviewerAttestation.findings[${idx}].line must be a positive safe integer.`,
        );
      }
      line = rec.line;
    }
    const remediation =
      rec.remediation !== undefined
        ? assertNonEmptyString(
            rec.remediation,
            `ReviewerAttestation.findings[${idx}].remediation`,
          )
        : undefined;
    return {
      severity: rec.severity as ReviewFindingSeverity,
      title,
      file,
      ...(line !== undefined ? { line } : {}),
      summary,
      ...(remediation !== undefined ? { remediation } : {}),
    };
  });

  const completedAt = assertIsoTimestamp(obj.completedAt, 'ReviewerAttestation.completedAt');

  return {
    manifestId: obj.manifestId.toLowerCase(),
    role: obj.role as ReviewerRole,
    promptVersion,
    modelId,
    verdict: obj.verdict as ReviewVerdict,
    findings,
    completedAt,
  };
}

export function parsePrReadinessState(input: unknown): PrReadinessState {
  if (typeof input !== 'string' || !PR_READINESS_STATES.has(input as PrReadinessState)) {
    throw new ValidationError(
      `Invalid PrReadinessState "${String(input)}"; expected one of pending, blocked, unknown, no_checks_reported, github_reports_ready.`,
    );
  }
  return input as PrReadinessState;
}

export function parsePatchEditRequest(input: unknown): PatchEditRequest {
  const obj = assertRecord(input, 'PatchEditRequest');
  const filePath = assertSafeRelativeRepoPath(obj.path, 'PatchEditRequest.path');
  if (
    typeof obj.expectedContentHash !== 'string' ||
    !SHA256_HEX_REGEX.test(obj.expectedContentHash)
  ) {
    throw new ValidationError(
      'PatchEditRequest.expectedContentHash must be a 64-hex SHA-256 digest.',
    );
  }
  if (
    typeof obj.startLine !== 'number' ||
    !Number.isSafeInteger(obj.startLine) ||
    obj.startLine < 1
  ) {
    throw new ValidationError('PatchEditRequest.startLine must be an integer >= 1.');
  }
  if (
    typeof obj.endLine !== 'number' ||
    !Number.isSafeInteger(obj.endLine) ||
    obj.endLine < obj.startLine
  ) {
    throw new ValidationError('PatchEditRequest.endLine must be an integer >= startLine.');
  }
  if (typeof obj.replacementText !== 'string') {
    throw new ValidationError('PatchEditRequest.replacementText must be a string.');
  }

  return {
    path: filePath,
    expectedContentHash: obj.expectedContentHash.toLowerCase(),
    startLine: obj.startLine,
    endLine: obj.endLine,
    replacementText: obj.replacementText,
  };
}

export function parseEmbeddingState(input: unknown): EmbeddingState {
  if (typeof input !== 'string' || !EMBEDDING_STATES.has(input as EmbeddingState)) {
    throw new ValidationError(
      `Invalid EmbeddingState "${String(input)}"; expected pending, embedded, skipped_unattributed, or failed.`,
    );
  }
  return input as EmbeddingState;
}

export function parseSemanticStatus(input: unknown): SemanticStatus {
  if (typeof input !== 'string' || !SEMANTIC_STATUSES.has(input as SemanticStatus)) {
    throw new ValidationError(
      `Invalid SemanticStatus "${String(input)}"; expected ready, indexing, or degraded.`,
    );
  }
  return input as SemanticStatus;
}
