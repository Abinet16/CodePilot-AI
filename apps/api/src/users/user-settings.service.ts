import { Injectable } from "@nestjs/common";
import type { UpdateUserSettingsRequest, UserSettings } from "@codepilot/contracts";
import { DEFAULT_USER_SETTINGS } from "@codepilot/contracts";
import type { UserSettings as UserSettingsRow } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

function toSettings(row: UserSettingsRow | null): UserSettings {
  return row ? { theme: row.theme, updatedAt: row.updatedAt.toISOString() } : DEFAULT_USER_SETTINGS;
}

/** The signed-in user's own preferences. The row is created on the first save; until then the defaults apply. */
@Injectable()
export class UserSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string): Promise<UserSettings> {
    return toSettings(await this.prisma.userSettings.findUnique({ where: { userId } }));
  }

  async update(userId: string, changes: UpdateUserSettingsRequest): Promise<UserSettings> {
    const row = await this.prisma.userSettings.upsert({ where: { userId }, create: { userId, ...changes }, update: changes });
    return toSettings(row);
  }
}
