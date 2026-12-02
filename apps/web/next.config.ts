import path from "node:path";
import type { NextConfig } from "next";

const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // Container builds (infra/docker/Dockerfile) set NEXT_OUTPUT=standalone: a self-contained
  // server with only the files it needs. Traced from the repository root for workspace packages.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const, outputFileTracingRoot: path.join(__dirname, "../..") } : {}),
  // Compile the shared contracts package from source.
  transpilePackages: ["@codepilot/contracts"],
  poweredByHeader: false,
  // Rewrites are resolved at build time: API_ORIGIN must be set when building (a Docker build arg).
  // Browsers only ever talk to this origin. /api is proxied to the NestJS API,
  // so session cookies are first-party and SameSite=Lax protects mutations.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_ORIGIN}/api/:path*` }];
  },
};

export default nextConfig;
