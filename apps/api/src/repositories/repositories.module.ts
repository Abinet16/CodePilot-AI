import { Module } from "@nestjs/common";
import { GithubModule } from "../github/github.module";
import { TasksModule } from "../tasks/tasks.module";
import { RepositoriesController } from "./repositories.controller";
import { RepositoriesService } from "./repositories.service";

@Module({
  imports: [TasksModule, GithubModule],
  controllers: [RepositoriesController],
  providers: [RepositoriesService],
})
export class RepositoriesModule {}
