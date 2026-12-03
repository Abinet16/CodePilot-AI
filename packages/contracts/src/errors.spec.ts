import { ApiErrorSchema, isApiError } from "./errors";

describe("ApiErrorSchema", () => {
  it("accepts the minimal envelope and one with validation issues and a request id", () => {
    expect(isApiError({ statusCode: 404, error: "Not Found", message: "Task not found" })).toBe(true);
    const validation = {
      statusCode: 400,
      error: "Bad Request",
      message: "Invalid request body",
      issues: [{ path: "description", message: "Too small" }],
      requestId: "3f0b1d1e-9a43-4c1e-8f7d-0c5c2b8a9e11",
    };
    expect(ApiErrorSchema.parse(validation)).toEqual(validation);
  });

  it("rejects bodies that are not error envelopes", () => {
    expect(isApiError({ status: "ok", checks: {} })).toBe(false);
    expect(isApiError({ statusCode: 200, error: "OK", message: "fine" })).toBe(false);
    expect(isApiError({ statusCode: 400, error: "Bad Request", message: ["a", "b"] })).toBe(false);
    expect(isApiError({ statusCode: 400, error: "Bad Request", message: "x", issues: [{ path: ["a"], message: "m" }] })).toBe(false);
    expect(isApiError(null)).toBe(false);
  });
});
