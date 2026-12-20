import { formatSafeErrorForLog, redactText } from "../redaction/index.ts";

export type CopilotAdapterErrorCode =
  | "MISSING_CREDENTIALS"
  | "AUTH_ERROR"
  | "INVALID_CONFIGURATION"
  | "SDK_ERROR"
  | "ADAPTER_DISPOSED"
  | "ABORTED";

export function redactSensitiveText(input: string): string {
  return redactText(input);
}

export class CopilotAdapterError extends Error {
  readonly code: CopilotAdapterErrorCode;
  readonly safeMessage: string;

  constructor(
    code: CopilotAdapterErrorCode,
    message: string,
    options?: { cause?: unknown; safeMessage?: string },
  ) {
    const safe = formatSafeErrorForLog(
      options?.safeMessage ?? message,
      "Copilot adapter error (diagnostic withheld).",
    );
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
  constructor(
    message = "Copilot authorization failed",
    options?: { cause?: unknown; safeMessage?: string },
  ) {
    super("AUTH_ERROR", message, {
      ...options,
      safeMessage: options?.safeMessage ?? "Copilot authorization failed",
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
