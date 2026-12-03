import { Inject, Injectable, OnApplicationShutdown } from "@nestjs/common";
import type { DynamicModule, Type } from "@nestjs/common";
import type { Telemetry } from "@codepilot/observability";

export const TELEMETRY = Symbol("TELEMETRY");

/**
 * Flushes pending spans when the application shuts down (SIGTERM via
 * enableShutdownHooks, or app.close()). Nest re-raises the signal after its
 * hooks run, so `beforeExit` never fires and spans would otherwise be lost.
 */
@Injectable()
export class TelemetryShutdown implements OnApplicationShutdown {
  constructor(@Inject(TELEMETRY) private readonly telemetry: Telemetry) {}

  async onApplicationShutdown(): Promise<void> {
    await this.telemetry.shutdown();
  }
}

/** Wraps the root module so the telemetry started before Nest is flushed by Nest's own shutdown. */
export function withTelemetryShutdown(root: Type, telemetry: Telemetry): DynamicModule {
  return { module: root, providers: [{ provide: TELEMETRY, useValue: telemetry }, TelemetryShutdown] };
}
