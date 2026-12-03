import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { startTelemetry } from "@codepilot/observability";
import { AppModule } from "./app.module";
import { ApiExceptionFilter, bodyParserErrors } from "./common/api-error.filter";
import { jsonBodiesOnly } from "./common/json-only";
import { NestLogger, apiLogger, requestContext } from "./common/logging";
import { withTelemetryShutdown } from "./common/telemetry-shutdown";
import type { ApiConfig } from "./config";
import { API_CONFIG } from "./config";

export function configureApp(app: NestExpressApplication): void {
  // Which X-Forwarded-For hops decide req.ip (the key of anonymous rate limits). Off unless configured.
  app.set("trust proxy", app.get<ApiConfig>(API_CONFIG).TRUST_PROXY);
  // Before routing, so every request (including rejected ones) gets an id, a span, and a log line.
  app.use(requestContext(apiLogger()));
  // JSON bodies only: what a cross-site form can send (urlencoded, multipart, text) never reaches a route.
  app.use(jsonBodiesOnly());
  // GitHub webhook payloads can be large; signature checks need the raw bytes (rawBody: true).
  app.useBodyParser("json", { limit: "5mb" });
  // Parse errors get fixed messages (never an echo of the body), then the filter below.
  app.use(bodyParserErrors());
  // One error shape (ApiError) for every failure, including middleware refusals and unknown routes.
  app.useGlobalFilters(new ApiExceptionFilter(apiLogger()));
  app.setGlobalPrefix("api");
  app.enableShutdownHooks();
}

async function bootstrap(): Promise<void> {
  // Tracing starts first so the spans of everything after it are recorded.
  const telemetry = startTelemetry({ serviceName: "codepilot-api" });
  const log = apiLogger();
  const app = await NestFactory.create<NestExpressApplication>(withTelemetryShutdown(AppModule, telemetry), { rawBody: true, bufferLogs: true });
  app.useLogger(new NestLogger(log));
  const config = app.get<ApiConfig>(API_CONFIG);

  // The dashboard proxies /api to this server, so browsers talk same-origin.
  // CORS stays narrow for direct calls during development.
  app.enableCors({ origin: config.WEB_ORIGIN, credentials: true });
  configureApp(app);

  await app.listen(config.API_PORT);
  log.info({ port: config.API_PORT, tracing: telemetry.enabled }, "API listening");
}

if (require.main === module) void bootstrap();
