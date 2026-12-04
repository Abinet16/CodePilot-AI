import { z } from "zod";
import { IsoDateTimeSchema } from "./pagination";
import { PLAN_FILE_CHANGES } from "./plan";

/**
 * The model's proposed change set for an approved plan. Paths and text are
 * untrusted model output: the worker checks every file against the approved
 * plan and the path policy, and applies edits only inside the workspace.
 */
export const FileEditSchema = z.object({
  /** Exact text from the current file. It must occur exactly once. */
  find: z.string().min(1).max(20_000),
  replace: z.string().max(50_000),
});

export type FileEdit = z.infer<typeof FileEditSchema>;

const patchPath = z.string().min(1).max(500);

export const PatchFileSchema = z.discriminatedUnion("change", [
  z.object({ path: patchPath, change: z.literal("modify"), edits: z.array(FileEditSchema).min(1).max(50) }),
  z.object({ path: patchPath, change: z.literal("create"), content: z.string().max(200_000) }),
  z.object({ path: patchPath, change: z.literal("delete") }),
]);

export type PatchFile = z.infer<typeof PatchFileSchema>;

export const PatchProposalSchema = z.object({
  summary: z.string().min(1).max(2_000),
  /** Subject line only; the worker adds the body and trailers. */
  commitMessage: z
    .string()
    .trim()
    .min(1)
    .max(72)
    // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), "must be a single line without control characters"),
  files: z.array(PatchFileSchema).min(1).max(25),
});

export type PatchProposal = z.infer<typeof PatchProposalSchema>;

/** Like planning, the model may decline when the approved plan cannot be implemented as written. */
export const PatchOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("patch"), patch: PatchProposalSchema }),
  z.object({ kind: z.literal("rejected"), reason: z.string().min(1).max(2_000) }),
]);

export type PatchOutcome = z.infer<typeof PatchOutcomeSchema>;

/** Mirrors PatchStatus in the Prisma schema. */
export const PATCH_STATUSES = ["PROPOSED", "VERIFIED", "REJECTED", "SUPERSEDED", "SUBMITTED"] as const;
export type PatchStatus = (typeof PATCH_STATUSES)[number];

export const PatchStatusSchema = z.enum(PATCH_STATUSES);

export const PatchFileStatSchema = z.object({
  path: z.string(),
  change: z.enum(PLAN_FILE_CHANGES),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

export type PatchFileStat = z.infer<typeof PatchFileStatSchema>;

export const PatchSummarySchema = z.object({
  /** Counts every patch attempt on the task; a repair writes the next version. */
  version: z.number().int().positive(),
  status: PatchStatusSchema,
  /** The approved plan version this patch implements. */
  planVersion: z.number().int().positive(),
  baseSha: z.string(),
  commitSha: z.string(),
  treeSha: z.string(),
  branchName: z.string(),
  summary: z.string(),
  commitMessage: z.string(),
  model: z.string(),
  files: z.array(PatchFileStatSchema),
  /** Files in the approved plan that the patch left unchanged, so a reviewer can see what was skipped. */
  unchangedPlanFiles: z.array(z.string()),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
});

export type PatchSummary = z.infer<typeof PatchSummarySchema>;

export const PatchDetailSchema = PatchSummarySchema.extend({
  /** Unified diff against baseSha, as stored. Render as text only. */
  diff: z.string(),
});

export type PatchDetail = z.infer<typeof PatchDetailSchema>;
