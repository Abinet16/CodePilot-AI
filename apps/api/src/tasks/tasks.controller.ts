import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, UseGuards } from "@nestjs/common";
import {
  AgentRunSummary,
  ApprovePlanRequest,
  ApprovePlanRequestSchema,
  CreateTaskRequest,
  CreateTaskRequestSchema,
  ListTasksQuery,
  ListTasksQuerySchema,
  OpenPullRequestRequest,
  OpenPullRequestRequestSchema,
  PatchDetail,
  RequestPlanChangesRequest,
  RequestPlanChangesRequestSchema,
  TaskDetail,
  TaskPage,
} from "@codepilot/contracts";
import { AuthUser, CurrentUser, SessionGuard } from "../auth/session.guard";
import { ZodBodyPipe } from "../common/zod-body.pipe";
import { RateLimit } from "../rate-limit/rate-limit.decorator";
import { TasksService } from "./tasks.service";

@Controller("tasks")
@UseGuards(SessionGuard)
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Post()
  @RateLimit("task-create")
  create(@CurrentUser() user: AuthUser, @Body(new ZodBodyPipe(CreateTaskRequestSchema)) body: CreateTaskRequest): Promise<TaskDetail> {
    return this.tasks.create(user.id, body);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query(new ZodBodyPipe(ListTasksQuerySchema, "query")) query: ListTasksQuery): Promise<TaskPage> {
    return this.tasks.list(user.id, query);
  }

  @Get(":id")
  get(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<TaskDetail> {
    return this.tasks.get(user.id, id);
  }

  @Get(":id/runs")
  runs(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<AgentRunSummary[]> {
    return this.tasks.listRuns(user.id, id);
  }

  @Get(":id/patches/:version")
  getPatch(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("version", new ParseIntPipe()) version: number,
  ): Promise<PatchDetail> {
    return this.tasks.getPatch(user.id, id, version);
  }

  @Post(":id/cancel")
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param("id", new ParseUUIDPipe()) id: string): Promise<TaskDetail> {
    return this.tasks.cancel(user.id, id);
  }

  @Post(":id/plan/approve")
  @RateLimit("task-actions")
  @HttpCode(200)
  approvePlan(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodBodyPipe(ApprovePlanRequestSchema)) body: ApprovePlanRequest,
  ): Promise<TaskDetail> {
    return this.tasks.approvePlan(user.id, id, body.version);
  }

  @Post(":id/plan/request-changes")
  @RateLimit("task-actions")
  @HttpCode(200)
  requestPlanChanges(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodBodyPipe(RequestPlanChangesRequestSchema)) body: RequestPlanChangesRequest,
  ): Promise<TaskDetail> {
    return this.tasks.requestPlanChanges(user.id, id, body.version, body.feedback);
  }

  @Post(":id/pull-request")
  @RateLimit("task-actions")
  @HttpCode(200)
  openPullRequest(
    @CurrentUser() user: AuthUser,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodBodyPipe(OpenPullRequestRequestSchema)) body: OpenPullRequestRequest,
  ): Promise<TaskDetail> {
    return this.tasks.openPullRequest(user.id, id, body.patchVersion);
  }
}
