import { Controller, Get, UseGuards } from "@nestjs/common";
import type { InstallationSummary } from "@codepilot/contracts";
import { AuthUser, CurrentUser, SessionGuard } from "../auth/session.guard";
import { InstallationsService } from "./installations.service";

@Controller("installations")
@UseGuards(SessionGuard)
export class InstallationsController {
  constructor(private readonly installations: InstallationsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<InstallationSummary[]> {
    return this.installations.listForUser(user.id);
  }
}
