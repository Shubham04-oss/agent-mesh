import {
  AuthenticationException,
  ConflictException,
  GenericServerException,
  NotFoundException,
  OauthException,
  RateLimitExceededException,
  UnprocessableEntityException,
} from "@workos-inc/node";

/** Error codes of the auth API agreed with the web app. */
export type AuthErrorCode =
  | "invalid_credentials"
  | "invalid_code"
  | "code_expired"
  | "rate_limited"
  | "weak_password"
  | "invalid_email"
  | "not_configured"
  | "server_error";

export class AuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 429 | 500 | 503,
    readonly code: AuthErrorCode,
    message: string,
    readonly field?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export function authErrorResponse(err: AuthError): Response {
  const headers: Record<string, string> = {};
  if (err.retryAfterSeconds) headers["retry-after"] = String(err.retryAfterSeconds);
  return Response.json(
    { error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) } },
    { status: err.status, headers },
  );
}

export const rateLimited = (retryAfterMs: number) =>
  new AuthError(429, "rate_limited", "Too many attempts. Try again later.", undefined, Math.max(1, Math.ceil(retryAfterMs / 1000)));

const statusOf = (err: unknown): number | undefined =>
  typeof err === "object" && err !== null && "status" in err && typeof err.status === "number" ? err.status : undefined;

const textOf = (err: unknown): string =>
  err instanceof Error ? `${(err as { code?: string }).code ?? ""} ${err.message}`.toLowerCase() : "";

/**
 * Maps a WorkOS SDK error to our API error. WorkOS's docs don't list the exact codes for a wrong
 * password or code, so any client error (4xx) from a credential or code grant is treated as a
 * failed attempt: `invalid_credentials` for passwords, `invalid_code` (or `code_expired` when
 * WorkOS says it expired) for codes. Anything else is a server error.
 */
export function mapWorkOSError(err: unknown, grant: "password" | "code"): AuthError {
  if (err instanceof AuthError) return err;
  if (err instanceof RateLimitExceededException) return rateLimited((err.retryAfter ?? 60) * 1000);
  const status = statusOf(err);
  const clientError =
    err instanceof UnprocessableEntityException ||
    err instanceof NotFoundException ||
    err instanceof OauthException ||
    err instanceof AuthenticationException ||
    ((err instanceof GenericServerException || status !== undefined) && status !== undefined && status >= 400 && status < 500);
  if (!clientError) return new AuthError(500, "server_error", "Authentication is unavailable. Try again.");
  if (grant === "password") return new AuthError(401, "invalid_credentials", "Incorrect email or password.");
  if (textOf(err).includes("expired")) return new AuthError(401, "code_expired", "This code has expired. Request a new one.");
  return new AuthError(401, "invalid_code", "That code is not valid.");
}

/** The WorkOS password-policy message when creating a user or resetting a password fails on it. */
export function weakPasswordFrom(err: unknown): AuthError | null {
  if (!(err instanceof UnprocessableEntityException || err instanceof GenericServerException)) return null;
  if (!textOf(err).includes("password")) return null;
  return new AuthError(400, "weak_password", err.message || "Choose a stronger password.", "password");
}

/** True when WorkOS refused to create a user because the email is taken. */
export function isEmailTaken(err: unknown): boolean {
  if (err instanceof ConflictException) return true;
  const t = textOf(err);
  return (err instanceof UnprocessableEntityException || err instanceof GenericServerException) &&
    (t.includes("already") || t.includes("exists") || t.includes("taken"));
}
