import { redactSensitive } from './redaction.js';

export interface ArchonErrorOptions {
  readonly cause?: unknown;
  readonly details?: Readonly<Record<string, unknown>>;
}

export class ArchonError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(
    code: string,
    message: string,
    httpStatus = 500,
    options?: ArchonErrorOptions,
  ) {
    const safeMessage = redactSensitive(message).redacted;
    super(safeMessage, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = options?.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  public toSafeJSON(): {
    readonly name: string;
    readonly code: string;
    readonly message: string;
    readonly httpStatus: number;
  } {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      httpStatus: this.httpStatus,
    };
  }
}

export class ConfigError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('CONFIG_ERROR', message, 500, options);
  }
}

export class ValidationError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('VALIDATION_ERROR', message, 400, options);
  }
}

export class KeyProviderError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('KEY_PROVIDER_ERROR', message, 500, options);
  }
}

export class UnauthorizedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('UNAUTHORIZED', message, 401, options);
  }
}

export class AllowlistDeniedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('ALLOWLIST_DENIED', message, 403, options);
  }
}

export class RepoAccessDeniedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('REPO_ACCESS_DENIED', message, 403, options);
  }
}

export class CliAuthForbiddenError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('CLI_AUTH_FORBIDDEN', message, 403, options);
  }
}

export class CapabilityRevokedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('CAPABILITY_REVOKED', message, 401, options);
  }
}

export class SandboxPolicyError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('SANDBOX_POLICY_VIOLATION', message, 403, options);
  }
}

export class EgressBlockedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('EGRESS_BLOCKED', message, 403, options);
  }
}

export class BundleValidationError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('BUNDLE_VALIDATION_ERROR', message, 400, options);
  }
}

export class PublishConflictError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('PUBLISH_CONFLICT', message, 409, options);
  }
}

export class RedactedEditConflictError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('REDACTED_EDIT_CONFLICT', message, 409, options);
  }
}

export class RecoveryModeBlockedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('RECOVERY_MODE_BLOCKED', message, 423, options);
  }
}

export class ApprovalRequiredError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('APPROVAL_REQUIRED', message, 403, options);
  }
}

export class GenerationStaleError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('GENERATION_STALE', message, 409, options);
  }
}

export class AutonomyBudgetExhaustedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('AUTONOMY_BUDGET_EXHAUSTED', message, 429, options);
  }
}

export class BudgetExhaustedError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('BUDGET_EXHAUSTED', message, 429, options);
  }
}

export class ReviewIncompleteError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('REVIEW_INCOMPLETE', message, 422, options);
  }
}

export class EmbeddingProviderError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('EMBEDDING_PROVIDER_ERROR', message, 502, options);
  }
}

export class EmbeddingValidationError extends ArchonError {
  public constructor(message: string, options?: ArchonErrorOptions) {
    super('EMBEDDING_VALIDATION_ERROR', message, 400, options);
  }
}
