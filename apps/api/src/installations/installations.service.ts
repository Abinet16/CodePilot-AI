import { Injectable } from "@nestjs/common";
import type { InstallationSummary } from "@codepilot/contracts";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Installations are listed only through the user's repository access (which
 * comes from GitHub at sign-in), so an installation is visible exactly when
 * the user can reach at least one of its repositories, and its counts cover
 * only those repositories.
 */
@Injectable()
export class InstallationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForUser(userId: string): Promise<InstallationSummary[]> {
    const accessible = { removedAt: null, access: { some: { userId } } } satisfies Prisma.RepositoryWhereInput;
    const [installations, enabled] = await Promise.all([
      this.prisma.githubInstallation.findMany({
        where: { repositories: { some: accessible } },
        include: { _count: { select: { repositories: { where: accessible } } } },
        orderBy: [{ accountLogin: "asc" }, { id: "asc" }],
      }),
      this.prisma.repository.groupBy({ by: ["installationId"], where: { ...accessible, enabled: true }, _count: { _all: true } }),
    ]);
    const enabledCounts = new Map(enabled.map((e) => [e.installationId, e._count._all]));
    return installations.map((i) => ({
      id: i.id,
      installationId: Number(i.installationId),
      accountLogin: i.accountLogin,
      accountType: i.accountType,
      status: i.status,
      suspended: i.status === "SUSPENDED",
      repositoryCount: i._count.repositories,
      enabledRepositoryCount: enabledCounts.get(i.id) ?? 0,
    }));
  }
}
