import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { AuditLogPage, ListAuditLogsQuery, ListAuditLogsQuerySchema } from "@codepilot/contracts";
import { AuthUser, CurrentUser, SessionGuard } from "../auth/session.guard";
import { ZodBodyPipe } from "../common/zod-body.pipe";
import { AuditLogsService } from "./audit-logs.service";

@Controller("audit-logs")
@UseGuards(SessionGuard)
export class AuditLogsController {
  constructor(private readonly auditLogs: AuditLogsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query(new ZodBodyPipe(ListAuditLogsQuerySchema, "query")) query: ListAuditLogsQuery): Promise<AuditLogPage> {
    return this.auditLogs.page(user.id, query);
  }
}
