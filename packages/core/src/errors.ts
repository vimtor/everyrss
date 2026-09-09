import { Schema } from "effect"

export class InvalidInput extends Schema.TaggedError<InvalidInput>()(
  "InvalidInput",
  {
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  {
    message: Schema.String,
  },
  { httpApiStatus: 401 },
) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()(
  "Forbidden",
  {
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  {
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class Conflict extends Schema.TaggedError<Conflict>()(
  "Conflict",
  {
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {}

export class UpstreamError extends Schema.TaggedError<UpstreamError>()(
  "UpstreamError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 502 },
) {}

export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "Unavailable",
  {
    message: Schema.String,
  },
  { httpApiStatus: 503 },
) {}

export class RateLimited extends Schema.TaggedError<RateLimited>()(
  "RateLimited",
  {
    message: Schema.String,
    retryAfter: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  },
  { httpApiStatus: 503 },
) {}

export const RetrievalFailure = Schema.Union([UpstreamError, Unavailable, RateLimited])
export type RetrievalFailure = typeof RetrievalFailure.Type

export class FallbackError extends Schema.TaggedError<FallbackError>()(
  "FallbackError",
  {
    message: Schema.String,
    failures: Schema.Array(Schema.Struct({ backend: Schema.String, error: RetrievalFailure })),
  },
  { httpApiStatus: 502 },
) {}

export class StorageError extends Schema.TaggedError<StorageError>()(
  "StorageError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 500 },
) {}

export type FeedBrewError =
  | InvalidInput
  | Unauthorized
  | Forbidden
  | NotFound
  | Conflict
  | UpstreamError
  | Unavailable
  | StorageError
  | RateLimited
  | FallbackError
export const Errors = [
  InvalidInput,
  Unauthorized,
  Forbidden,
  NotFound,
  Conflict,
  UpstreamError,
  Unavailable,
  StorageError,
  RateLimited,
  FallbackError,
] as const
