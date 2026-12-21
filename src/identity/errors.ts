export class NotAdmittedError extends Error {
  readonly githubId?: string;

  constructor(message = "not admitted", githubId?: string) {
    super(message);
    this.name = "NotAdmittedError";
    if (githubId !== undefined) {
      this.githubId = githubId;
    }
  }
}

export class AdmissionLimitError extends Error {
  readonly cap: number;
  readonly activeCount: number;

  constructor(cap: number, activeCount: number) {
    super(`Workspace admission limit reached (${activeCount}/${cap}).`);
    this.name = "AdmissionLimitError";
    this.cap = cap;
    this.activeCount = activeCount;
  }
}

export class UnauthorizedError extends Error {
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class CsrfError extends Error {
  constructor(message = "Invalid or missing CSRF token.") {
    super(message);
    this.name = "CsrfError";
  }
}

export class MissingCredentialError extends Error {
  readonly githubId: string;
  readonly kind: "copilotToken" | "githubToken";
  readonly needsReauth: boolean;

  constructor(githubId: string, kind: "copilotToken" | "githubToken", needsReauth = false) {
    super(
      needsReauth
        ? `Credential ${kind} for user ${githubId} expired and could not be refreshed; a new GitHub sign-in is required.`
        : `Missing ${kind} credential for user ${githubId}.`,
    );
    this.name = "MissingCredentialError";
    this.githubId = githubId;
    this.kind = kind;
    this.needsReauth = needsReauth;
  }
}

export class IdentityOwnerError extends Error {
  constructor(message = "Only the workspace owner may perform this action.") {
    super(message);
    this.name = "IdentityOwnerError";
  }
}

export class InvalidAdmissionCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAdmissionCapError";
  }
}

export class IdentityConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityConfigError";
  }
}
