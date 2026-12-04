import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer, Reflector } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { SessionGuard } from "../src/auth/session.guard";
import { RATE_LIMIT_POLICY, RateLimitPolicy } from "../src/rate-limit/rate-limit.decorator";

/** Metadata key @SkipThrottle() sets (per throttler name), from @nestjs/throttler. */
const THROTTLER_SKIP = "THROTTLER:SKIP";

export interface DiscoveredRoute {
  /** "METHOD /api/path" with Nest's `:param` syntax. */
  key: string;
  /** The limiter policy the route is counted against, or "none" when it skips throttling. */
  rateLimit: RateLimitPolicy | "none";
  /** True when SessionGuard protects the route (on the handler or its controller). */
  session: boolean;
}

/** Every route the API serves, read from the controllers' metadata. */
export function discoverRouteDetails(app: NestExpressApplication): DiscoveredRoute[] {
  const reflector = new Reflector();
  const routes: DiscoveredRoute[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!controller) continue;
      const prefix = String(Reflect.getMetadata(PATH_METADATA, controller) ?? "");
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        // Read descriptors, not properties: getters on the prototype would run without an instance.
        const handler = Object.getOwnPropertyDescriptor(controller.prototype, name)?.value as unknown;
        if (name === "constructor" || typeof handler !== "function") continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        const routePath = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        if (method === undefined || routePath === undefined) continue;
        const targets = [handler as object, controller];
        const skip = reflector.getAllAndOverride<boolean | undefined>(`${THROTTLER_SKIP}default`, targets as never);
        const policy = reflector.getAllAndOverride<RateLimitPolicy | undefined>(RATE_LIMIT_POLICY, targets as never);
        const guards = targets.flatMap((t) => (Reflect.getMetadata(GUARDS_METADATA, t) as unknown[] | undefined) ?? []);
        for (const p of Array.isArray(routePath) ? routePath : [routePath]) {
          const full = ["api", prefix, p].map((s) => s.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
          routes.push({ key: `${RequestMethod[method]} /${full}`, rateLimit: skip ? "none" : (policy ?? "default"), session: guards.includes(SessionGuard) });
        }
      }
    }
  }
  return routes.sort((a, b) => a.key.localeCompare(b.key));
}

/** Every route the API serves, as "METHOD /api/path". */
export function discoverRoutes(app: NestExpressApplication): string[] {
  return discoverRouteDetails(app).map((r) => r.key);
}
