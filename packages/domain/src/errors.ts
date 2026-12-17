import { Data } from "effect";

export class ValidationError extends Data.TaggedError("ValidationError")<{
  readonly message: string;
  readonly field?: string;
}> {}

export class UnauthorizedError extends Data.TaggedError("UnauthorizedError")<{
  readonly message: string;
}> {}

export class ForbiddenError extends Data.TaggedError("ForbiddenError")<{
  readonly message: string;
}> {}

export class NotFoundError extends Data.TaggedError("NotFoundError")<{
  readonly resource: string;
  readonly id?: string;
}> {}

export class ConflictError extends Data.TaggedError("ConflictError")<{
  readonly message: string;
}> {}

export class ShareLockedError extends Data.TaggedError("ShareLockedError")<{
  readonly shareToken: string;
  readonly message: string;
}> {}

export class ShareExpiredError extends Data.TaggedError("ShareExpiredError")<{
  readonly shareToken: string;
  readonly message: string;
}> {}

export class CompileError extends Data.TaggedError("CompileError")<{
  readonly message: string;
  readonly diagnostics: ReadonlyArray<string>;
}> {}

export class PayloadTooLargeError extends Data.TaggedError("PayloadTooLargeError")<{
  readonly message: string;
  readonly maxBytes: number;
}> {}

export class RateLimitedError extends Data.TaggedError("RateLimitedError")<{
  readonly message: string;
  readonly retryAfterSeconds: number;
}> {}

export class StorageError extends Data.TaggedError("StorageError")<{
  readonly operation: string;
  readonly key?: string;
  readonly cause?: unknown;
}> {}

export class DatabaseError extends Data.TaggedError("DatabaseError")<{
  readonly operation: string;
  readonly cause?: unknown;
}> {}

export class OidcError extends Data.TaggedError("OidcError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type DomainError =
  | ValidationError
  | UnauthorizedError
  | ForbiddenError
  | NotFoundError
  | ConflictError
  | ShareLockedError
  | ShareExpiredError
  | CompileError
  | PayloadTooLargeError
  | RateLimitedError
  | StorageError
  | DatabaseError
  | OidcError;
