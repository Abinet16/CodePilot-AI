import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from "@nestjs/common";
import {
  IssuePage,
  ListIssuesQuery,
  ListIssuesQuerySchema,
  ListRepositoriesQuery,
  ListRepositoriesQuerySchema,
  RepositoryChecks,
  RepositoryChecksResponse,
  RepositoryChecksSchema,
  RepositoryDetail,
  RepositoryPage,
  RepositorySummary,
  UpdateRepositoryRequest,
  UpdateRepositoryRequestSchema,
} from "@codepilot/contracts";
import { AuthUser, CurrentUser, SessionGuard } from "../auth/session.guard";
import { ZodBodyPipe } from "../common/zod-body.pipe";
import { RateLimit } from "../rate-limit/rate-limit.decorator";
import { RepositoriesService } from "./repositories.service";

@Controller("repositories")
@UseGuards(SessionGuard)
export class RepositoriesController {
  constructor(private readonly repositories: RepositoriesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query(new ZodBodyPipe(ListRepositoriesQuerySchema, "query")) query: ListRepositoriesQuery): Promise<RepositoryPage> {
    return this.repositories.listForUser(user.id, query);
  }

  @Get(":id")
  detail(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<RepositoryDetail> {
    return this.repositories.getDetail(user.id, id);
  }

  @Get(":id/issues")
  issues(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query(new ZodBodyPipe(ListIssuesQuerySchema, "query")) query: ListIssuesQuery,
  ): Promise<IssuePage> {
    return this.repositories.listOpenIssues(user.id, id, query);
  }

  /** Starts a background re-import of the repository's open issues from GitHub. */
  @Post(":id/issues/sync")
  @RateLimit("task-actions")
  @HttpCode(202)
  syncIssues(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<RepositorySummary> {
    return this.repositories.requestIssueSync(user.id, id);
  }

  @Get(":id/checks")
  checks(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<RepositoryChecksResponse> {
    return this.repositories.getChecks(user.id, id);
  }

  @Put(":id/checks")
  setChecks(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodBodyPipe(RepositoryChecksSchema)) body: RepositoryChecks,
  ): Promise<RepositoryChecksResponse> {
    return this.repositories.setChecks(user.id, id, body);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodBodyPipe(UpdateRepositoryRequestSchema)) body: UpdateRepositoryRequest,
  ): Promise<RepositorySummary> {
    return this.repositories.setEnabled(user.id, id, body.enabled);
  }
}
