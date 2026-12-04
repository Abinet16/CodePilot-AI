import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";
import { UpdateUserSettingsRequest, UpdateUserSettingsRequestSchema, UserSettings } from "@codepilot/contracts";
import { AuthUser, CurrentUser, SessionGuard } from "../auth/session.guard";
import { ZodBodyPipe } from "../common/zod-body.pipe";
import { UserSettingsService } from "./user-settings.service";

@Controller("me")
@UseGuards(SessionGuard)
export class UserSettingsController {
  constructor(private readonly settings: UserSettingsService) {}

  @Get("settings")
  get(@CurrentUser() user: AuthUser): Promise<UserSettings> {
    return this.settings.get(user.id);
  }

  @Patch("settings")
  update(@CurrentUser() user: AuthUser, @Body(new ZodBodyPipe(UpdateUserSettingsRequestSchema)) body: UpdateUserSettingsRequest): Promise<UserSettings> {
    return this.settings.update(user.id, body);
  }
}
