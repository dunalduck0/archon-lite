export type CopilotAdapterErrorCode =
  | "MISSING_CREDENTIALS"
  | "AUTH_ERROR"
  | "INVALID_CONFIGURATION"
  | "SDK_ERROR"
  | "ADAPTER_DISPOSED"
  | "ABORTED";

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{8,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:token|secret|password|apikey|api_key)\s*[=:]\s*\S+/gi,
];

export function redactSensitiveText(input: string): string {
  let result = input;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  return result;
}

export class CopilotAdapterError extends Error {
  readonly code: CopilotAdapterErrorCode;
  readonly safeMessage: string;

  constructor(
    code: CopilotAdapterErrorCode,
    message: string,
    options?: { cause?: unknown; safeMessage?: string },
  ) {
    const safe = redactSensitiveText(options?.safeMessage ?? message);
    super(safe, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.safeMessage = safe;
  }
}

export class CopilotCredentialError extends CopilotAdapterError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("MISSING_CREDENTIALS", message, options);
  }
}

export class CopilotAuthError extends CopilotAdapterError {
  constructor(message = "Copilot authorization failed", options?: { cause?: unknown }) {
    super("AUTH_ERROR", message, {
      ...options,
      safeMessage: "Copilot authorization failed",
    });
  }
}

export class CopilotConfigurationError extends CopilotAdapterError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("INVALID_CONFIGURATION", message, options);
  }
}

export class CopilotSdkError extends CopilotAdapterError {
  constructor(message: string, options?: { cause?: unknown; safeMessage?: string }) {
    super("SDK_ERROR", message, options);
  }
}

export class CopilotDisposedError extends CopilotAdapterError {
  constructor(message = "Copilot adapter has already been disposed.") {
    super("ADAPTER_DISPOSED", message);
  }
}

export class CopilotAbortedError extends CopilotAdapterError {
  constructor(message = "Copilot run was aborted.") {
    super("ABORTED", message);
  }
}
