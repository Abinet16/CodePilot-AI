import { z } from "zod";

/** One field-level validation problem: `path` is the dotted path into the body or query ("" for the whole value). */
export const ApiErrorIssueSchema = z.object({
  path: z.string(),
  message: z.string(),
});

export type ApiErrorIssue = z.infer<typeof ApiErrorIssueSchema>;

/**
 * The body of every error response the API sends, whatever failed: validation,
 * authentication, a missing resource, rate limiting, or an unexpected fault.
 * `message` is safe to show to a user; it never carries stack traces, SQL, or
 * secrets. `requestId` matches the x-request-id response header and the
 * server's log lines for the request.
 */
export const ApiErrorSchema = z.object({
  statusCode: z.number().int().min(400).max(599),
  /** The HTTP reason phrase for statusCode, e.g. "Not Found" or "Too Many Requests". */
  error: z.string(),
  message: z.string(),
  /** Present on validation failures (400). */
  issues: z.array(ApiErrorIssueSchema).optional(),
  requestId: z.string().optional(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

/** True when `body` has the shared error shape; lets clients read error bodies without trusting them. */
export function isApiError(body: unknown): body is ApiError {
  return ApiErrorSchema.safeParse(body).success;
}
