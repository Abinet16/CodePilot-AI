import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { withTelemetryShutdown } from "./telemetry-shutdown";

@Module({})
class RootModule {}

describe("withTelemetryShutdown", () => {
  it("flushes telemetry when the application shuts down", async () => {
    const telemetry = { enabled: true, shutdown: jest.fn().mockResolvedValue(undefined) };
    const app = await NestFactory.createApplicationContext(withTelemetryShutdown(RootModule, telemetry), { logger: false });
    expect(telemetry.shutdown).not.toHaveBeenCalled();
    await app.close();
    expect(telemetry.shutdown).toHaveBeenCalledTimes(1);
  });
});
