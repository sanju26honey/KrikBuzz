import type { ErrorCode } from '@krikbuzz/contracts';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  moderated: 422,
  rate_limited: 429,
  internal: 500,
};

/** An error the client is told about, sent as the contract's `ErrorResponse`. */
export class ApiError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.statusCode = STATUS[code];
  }
}
