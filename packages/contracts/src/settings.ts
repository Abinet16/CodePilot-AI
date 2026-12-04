import { z } from "zod";
import { IsoDateTimeSchema } from "./pagination";

/**
 * Per-user preferences. They only change how the dashboard looks: no setting
 * may weaken a human gate (plan approval and opening a pull request always
 * need a person).
 */
export const THEMES = ["SYSTEM", "LIGHT", "DARK"] as const;
export type Theme = (typeof THEMES)[number];

export const UserSettingsSchema = z.object({
  /** SYSTEM follows the browser's prefers-color-scheme. */
  theme: z.enum(THEMES),
  /** Null until the user first saves a setting (the defaults apply). */
  updatedAt: IsoDateTimeSchema.nullable(),
});

export type UserSettings = z.infer<typeof UserSettingsSchema>;

export const DEFAULT_USER_SETTINGS: UserSettings = { theme: "SYSTEM", updatedAt: null };

/** PATCH /me/settings: the fields to change. At least one is required; unknown fields are rejected. */
export const UpdateUserSettingsRequestSchema = z
  .object({ theme: z.enum(THEMES).optional() })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "At least one setting is required" });

export type UpdateUserSettingsRequest = z.infer<typeof UpdateUserSettingsRequestSchema>;
