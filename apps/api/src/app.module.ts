import { Module } from "@nestjs/common";
import { AuditLogsModule } from "./audit/audit-logs.module";
import { AuthModule } from "./auth/auth.module";
import { CoreModule } from "./core.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { GithubModule } from "./github/github.module";
import { HealthController } from "./health/health.controller";
import { InstallationsModule } from "./installations/installations.module";
import { OpenApiController } from "./openapi/openapi.controller";
import { RateLimitModule } from "./rate-limit/rate-limit.module";
import { RepositoriesModule } from "./repositories/repositories.module";
import { TasksModule } from "./tasks/tasks.module";
import { UsersModule } from "./users/users.module";

@Module({
  imports: [
    CoreModule,
    RateLimitModule,
    AuthModule,
    GithubModule,
    InstallationsModule,
    RepositoriesModule,
    TasksModule,
    DashboardModule,
    AuditLogsModule,
    UsersModule,
  ],
  controllers: [HealthController, OpenApiController],
})
export class AppModule {}
