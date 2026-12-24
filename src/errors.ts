/* Internal: Diffbot reports some failures as HTTP 200 with `{ errorCode, error }`. */

import { APIError, AuthError, RateLimitError } from "@diffbot/typescript";

/**
 * Throws when `body` carries an `errorCode` and lacks its result field, so a failure never
 * reads as an empty result.
 */
export function assertNoErrorBody(body: unknown, resultKey: string): void {
  if (typeof body !== "object" || body === null) return;
  const record = body as Record<string, unknown>;
  if (record.errorCode === undefined || record[resultKey] !== undefined) return;

  const status = Number(record.errorCode) || 500;
  const text = JSON.stringify(record);
  if (status === 401 || status === 403) throw new AuthError(status, text, {});
  if (status === 429) throw new RateLimitError(status, text, null, {});
  throw new APIError(status, text, {});
}
