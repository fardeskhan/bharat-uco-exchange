import { ApiError } from './api';

/** A problem found in the browser before anything is sent (e.g. a missing file), shown like an API error. */
export class ClientError extends Error {}

/** One wording for every error the UI shows. API errors carry the request id so support can trace them. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return `${e.message}${e.requestId ? ` (request ${e.requestId})` : ''}`;
  if (e instanceof ClientError) return e.message;
  if (e instanceof TypeError) return 'Could not reach the server. Check your connection and try again.';
  if (e instanceof Error && e.message) return e.message;
  return 'Something went wrong.';
}

export function isStatus(e: unknown, ...statuses: number[]): boolean {
  return e instanceof ApiError && statuses.includes(e.status);
}
