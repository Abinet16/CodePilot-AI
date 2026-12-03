# Database

PostgreSQL 16, accessed through Prisma 6 by the API and the worker. The web app never touches the database.

This page is an index. The canonical sources:

| Topic | Source |
| --- | --- |
| Schema | [`prisma/schema.prisma`](../prisma/schema.prisma) |
| Migrations (applied by the `migrate` service on deploy, `pnpm db:deploy` locally) | [`prisma/migrations/`](../prisma/migrations) |
| Entity-relationship diagram, integrity constraints and why they exist, notes per table | [architecture/data-model.md](architecture/data-model.md) |
| Task statuses (the Prisma enum mirrors `packages/contracts/src/task-status.ts`) | [architecture/state-machine.md](architecture/state-machine.md) |
| Backups, restore, and upgrades | [deployment.md](deployment.md#backups-and-restore) |

## Rules that matter when changing the schema

- **Changes go through review.** The Prisma schema is a shared file: schema changes need Architect review before merge (shared development rules). CI fails on drift between `schema.prisma` and the migrations.
- **Status changes are compare-and-set.** A task's status changes only through `UPDATE … WHERE status = :from` together with a `task_events` row in one transaction (`apps/worker/src/task-state.ts`).
- **History is append-only.** Plans, patches, and verifications are versioned rows; nothing is overwritten.
- **Derived data is rebuildable.** `repository_snapshots`, `repository_files`, `code_chunks`, and `code_symbols` are keyed by commit and safe to drop.
- **No credentials.** No column holds a token or secret; session tokens are stored only as SHA-256 hashes. Any future stored secret follows [ADR 0018](decisions/0018-credentials-at-rest.md).
- **JSON columns are validated on write and on read** against the shared Zod schemas (`ContextPackageSchema`, `ImplementationPlanSchema`, `RepositoryChecksSchema`).
