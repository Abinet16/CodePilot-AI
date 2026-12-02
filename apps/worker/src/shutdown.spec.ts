import { settlesWithin, shutdownGracefully } from "./shutdown";

const never = () => new Promise<void>(() => undefined);

describe("settlesWithin", () => {
  it("is true when the work resolves in time", async () => {
    await expect(settlesWithin(Promise.resolve(1), 50)).resolves.toBe(true);
  });

  it("is true when the work rejects in time", async () => {
    await expect(settlesWithin(Promise.reject(new Error("x")), 50)).resolves.toBe(true);
  });

  it("is false when the time runs out", async () => {
    await expect(settlesWithin(never(), 10)).resolves.toBe(false);
  });
});

describe("shutdownGracefully", () => {
  it("drains jobs, then closes resources in order", async () => {
    const order: string[] = [];
    const drained = await shutdownGracefully({
      drain: async () => void order.push("drain"),
      drainTimeoutMs: 100,
      steps: [
        { name: "queue", run: async () => void order.push("queue") },
        { name: "database", run: async () => void order.push("database") },
        { name: "telemetry", run: async () => void order.push("telemetry") },
      ],
    });
    expect(drained).toBe(true);
    expect(order).toEqual(["drain", "queue", "database", "telemetry"]);
  });

  it("abandons jobs that outlive the drain timeout and still closes everything", async () => {
    const onDrainTimeout = jest.fn();
    const closed: string[] = [];
    const drained = await shutdownGracefully({
      drain: never,
      drainTimeoutMs: 10,
      onDrainTimeout,
      steps: [{ name: "telemetry", run: async () => void closed.push("telemetry") }],
    });
    expect(drained).toBe(false);
    expect(onDrainTimeout).toHaveBeenCalledTimes(1);
    expect(closed).toEqual(["telemetry"]);
  });

  it("carries on past a failing or hanging step", async () => {
    const onStepError = jest.fn();
    const closed: string[] = [];
    await shutdownGracefully({
      drain: async () => undefined,
      drainTimeoutMs: 10,
      stepTimeoutMs: 10,
      onStepError,
      steps: [
        { name: "redis", run: () => Promise.reject(new Error("already closed")) },
        { name: "database", run: never },
        {
          name: "sync-throw",
          run: () => {
            throw new Error("boom");
          },
        },
        { name: "telemetry", run: async () => void closed.push("telemetry") },
      ],
    });
    expect(onStepError.mock.calls.map(([name]) => name)).toEqual(["redis", "database", "sync-throw"]);
    expect(closed).toEqual(["telemetry"]);
  });
});
