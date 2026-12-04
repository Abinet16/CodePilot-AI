import { z } from "zod";
import { InstallationStatusSchema } from "./repositories";

/** Mirrors GithubAccountType in the Prisma schema. Null when GitHub has not told us yet. */
export const GITHUB_ACCOUNT_TYPES = ["USER", "ORGANIZATION", "ENTERPRISE"] as const;

/**
 * A GitHub App installation through which the signed-in user can reach at
 * least one repository. Counts only include repositories the user can access.
 */
export const InstallationSummarySchema = z.object({
  id: z.uuid(),
  /** GitHub's numeric installation id. */
  installationId: z.number().int().positive(),
  accountLogin: z.string(),
  accountType: z.enum(GITHUB_ACCOUNT_TYPES).nullable(),
  status: InstallationStatusSchema,
  suspended: z.boolean(),
  repositoryCount: z.number().int().nonnegative(),
  enabledRepositoryCount: z.number().int().nonnegative(),
});

export type InstallationSummary = z.infer<typeof InstallationSummarySchema>;

export const InstallationListSchema = z.array(InstallationSummarySchema);
export type InstallationList = z.infer<typeof InstallationListSchema>;
