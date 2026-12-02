import { PrismaClient } from "@prisma/client";
import { SESSION_COOKIE } from "../common/cookies";
import { randomToken, sha256Hex } from "../common/crypto";
import { removeDemoData, seedDemoData } from "./demo-data";

const USAGE = `Usage: seed [--session] [--remove] [--force]

Loads demo data (user codepilot-demo, repository codepilot-demo/demo-app, and
tasks in every review state) so the dashboard can be shown without GitHub or a
model provider. Running it again resets the demo data. Other data is untouched.

  --session  also create a 24-hour session for the demo user and print its cookie
  --remove   delete the demo data instead of loading it
  --force    allow running with NODE_ENV=production
`;

export interface SeedOptions {
  session: boolean;
  remove: boolean;
  force: boolean;
}

/** Parses flags strictly: an unknown flag is an error, not a silent no-op. */
export function parseSeedArgs(argv: string[]): SeedOptions | { help: true } {
  const options: SeedOptions = { session: false, remove: false, force: false };
  for (const arg of argv) {
    // `pnpm db:seed -- --session` passes the separator through.
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") return { help: true };
    else if (arg === "--session") options.session = true;
    else if (arg === "--remove") options.remove = true;
    else if (arg === "--force") options.force = true;
    else throw new Error(`Unknown argument ${JSON.stringify(arg)}\n\n${USAGE}`);
  }
  if (options.remove && options.session) throw new Error("--session cannot be combined with --remove");
  return options;
}

/** Demo rows in a production database are a mistake unless someone explicitly asks for them. */
export function assertSeedAllowed(env: NodeJS.ProcessEnv, options: SeedOptions): void {
  if (env.NODE_ENV === "production" && !options.force) {
    throw new Error("Refusing to load demo data with NODE_ENV=production. Pass --force if this database is really a demo.");
  }
}

async function main(): Promise<void> {
  const parsed = parseSeedArgs(process.argv.slice(2));
  if ("help" in parsed) {
    process.stdout.write(USAGE);
    return;
  }
  assertSeedAllowed(process.env, parsed);

  const prisma = new PrismaClient();
  try {
    if (parsed.remove) {
      await removeDemoData(prisma);
      process.stdout.write("Demo data removed.\n");
      return;
    }
    const summary = await seedDemoData(prisma);
    process.stdout.write(`Demo data loaded: repository codepilot-demo/demo-app with ${summary.tasks.length} tasks.\n`);
    for (const t of summary.tasks) process.stdout.write(`  ${t.status.padEnd(24)} ${t.id}  ${t.description}\n`);

    if (parsed.session) {
      // Same scheme as real sessions: the database keeps only the hash of the token.
      const token = randomToken();
      await prisma.session.create({ data: { userId: summary.userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 24 * 3_600_000) } });
      process.stdout.write(
        `\nDemo session (24 hours). In your browser's developer tools, add a cookie for the dashboard origin:\n` +
          `  ${SESSION_COOKIE}=${token}\n` +
          `Anyone holding it can read the demo data. Run the seed again (or with --remove) to revoke it.\n`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
