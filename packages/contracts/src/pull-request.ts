import { z } from "zod";
import { IsoDateTimeSchema } from "./pagination";

/** Opening a PR names the verified patch version the reviewer looked at. */
export const OpenPullRequestRequestSchema = z.object({ patchVersion: z.number().int().positive() }).strict();
export type OpenPullRequestRequest = z.infer<typeof OpenPullRequestRequestSchema>;

/** Mirrors PullRequestStatus in the Prisma schema. */
export const PULL_REQUEST_STATUSES = ["DRAFT", "OPEN", "CLOSED", "MERGED"] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

export const PullRequestStatusSchema = z.enum(PULL_REQUEST_STATUSES);

export const PullRequestSummarySchema = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  status: PullRequestStatusSchema,
  /** The patch version that was pushed. */
  patchVersion: z.number().int().positive().nullable(),
  branchName: z.string(),
  baseBranch: z.string(),
  /** The head commit on GitHub, updated by webhooks and reconciliation. */
  headSha: z.string(),
  createdAt: IsoDateTimeSchema,
  mergedAt: IsoDateTimeSchema.nullable(),
  closedAt: IsoDateTimeSchema.nullable(),
  /** When CodePilot last confirmed the state with GitHub. */
  lastSyncedAt: IsoDateTimeSchema.nullable(),
});

export type PullRequestSummary = z.infer<typeof PullRequestSummarySchema>;
