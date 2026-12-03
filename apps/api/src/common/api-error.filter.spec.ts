import type { ArgumentsHost } from "@nestjs/common";
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Logger } from "@codepilot/observability";
import { withLogContext } from "@codepilot/observability";
import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { ZodBodyPipe } from "./zod-body.pipe";
import { ApiExceptionFilter, INTERNAL_ERROR_MESSAGE, bodyParserErrors, reasonPhrase } from "./api-error.filter";
import { CreateTaskRequestSchema } from "@codepilot/contracts";

function harness(headersSent = false) {
  const log = { warn: jest.fn(), error: jest.fn() };
  const res = { headersSent, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), end: jest.fn() };
  const req = { method: "GET", originalUrl: "/api/tasks?cursor=abc" };
  const host = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ArgumentsHost;
  const filter = new ApiExceptionFilter(log as unknown as Logger);
  const run = (exception: unknown) => {
    withLogContext({ requestId: "req-filter-0001" }, () => filter.catch(exception, host));
    return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] as Record<string, unknown> };
  };
  return { run, log, res };
}

const known = (code: string) => new Prisma.PrismaClientKnownRequestError(`Invalid \`prisma.task.update()\` invocation: SELECT * FROM "Task" WHERE secret`, { code, clientVersion: "6.19.3" });

describe("ApiExceptionFilter", () => {
  it("sends an HttpException's status, message, reason phrase, and the request id", () => {
    const { run, log } = harness();
    expect(run(new NotFoundException("Task not found"))).toEqual({
      status: 404,
      body: { statusCode: 404, error: "Not Found", message: "Task not found", requestId: "req-filter-0001" },
    });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("uses the reason phrase when an HttpException has no message, and the string response when it is one", () => {
    expect(harness().run(new UnauthorizedException()).body).toMatchObject({ statusCode: 401, error: "Unauthorized", message: "Unauthorized" });
    expect(harness().run(new HttpException("Slow down", 429)).body).toMatchObject({ statusCode: 429, error: "Too Many Requests", message: "Slow down" });
  });

  it("joins array messages into one string", () => {
    const { body } = harness().run(new BadRequestException(["name must be a string", "age must be a number"]));
    expect(body).toMatchObject({ statusCode: 400, error: "Bad Request", message: "name must be a string; age must be a number" });
  });

  it("keeps the issues ZodBodyPipe attaches, in the same shape", () => {
    let thrown: unknown;
    try {
      new ZodBodyPipe(CreateTaskRequestSchema).transform({ repositoryId: "not-a-uuid", description: "short" });
    } catch (err) {
      thrown = err;
    }
    const { status, body } = harness().run(thrown);
    expect(status).toBe(400);
    expect(body).toMatchObject({ statusCode: 400, error: "Bad Request", message: "Invalid request body", requestId: "req-filter-0001" });
    expect(body.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: "repositoryId" }), expect.objectContaining({ path: "description" })]));
    for (const issue of body.issues as Array<Record<string, unknown>>) expect(Object.keys(issue).sort()).toEqual(["message", "path"]);
  });

  it("drops an issues field that is not a list of { path, message }", () => {
    const { body } = harness().run(new BadRequestException({ message: "bad", issues: [{ path: ["a"], code: "x" }] }));
    expect(body).not.toHaveProperty("issues");
  });

  it("keeps deliberate 5xx HttpExceptions, logging them as warnings", () => {
    const { run, log } = harness();
    expect(run(new ServiceUnavailableException("GitHub App is not configured on this server")).body).toMatchObject({
      statusCode: 503,
      message: "GitHub App is not configured on this server",
    });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(harness().run(new BadGatewayException("GitHub request failed")).body).toMatchObject({ statusCode: 502, error: "Bad Gateway" });
  });

  it("maps an unhandled Prisma P2025 to 404 and P2002 to 409 without leaking the query", () => {
    const notFound = harness().run(known("P2025"));
    expect(notFound).toEqual({ status: 404, body: { statusCode: 404, error: "Not Found", message: "Not found", requestId: "req-filter-0001" } });
    const conflict = harness().run(known("P2002"));
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ statusCode: 409, error: "Conflict" });
    expect(JSON.stringify([notFound, conflict])).not.toMatch(/SELECT|prisma|secret/);
  });

  it("maps database connection failures to 503 and logs them", () => {
    for (const exception of [known("P1001"), known("P2024"), new Prisma.PrismaClientInitializationError("Can't reach database server at db:5432", "6.19.3")]) {
      const { run, log } = harness();
      const { status, body } = run(exception);
      expect(status).toBe(503);
      expect(body).toMatchObject({ statusCode: 503, error: "Service Unavailable", message: "Service temporarily unavailable" });
      expect(JSON.stringify(body)).not.toContain("5432");
      expect(log.error).toHaveBeenCalledTimes(1);
    }
  });

  it("treats other Prisma errors as unexpected 500s", () => {
    expect(harness().run(known("P2003")).body).toMatchObject({ statusCode: 500, message: INTERNAL_ERROR_MESSAGE });
  });

  it("turns anything else into a generic 500, logging the full error but never sending it", () => {
    const { run, log } = harness();
    const secret = new Error('duplicate key violates "users_pkey" password=hunter2 token=ghs_abcdefghijklmnop');
    const { status, body } = run(secret);
    expect(status).toBe(500);
    expect(body).toEqual({ statusCode: 500, error: "Internal Server Error", message: INTERNAL_ERROR_MESSAGE, requestId: "req-filter-0001" });
    expect(JSON.stringify(body)).not.toMatch(/hunter2|ghs_|users_pkey|at Object|\.ts:/);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ err: secret, method: "GET", path: "/api/tasks", status: 500 }), "unhandled error");
  });

  it("handles thrown non-errors", () => {
    const { run, log } = harness();
    expect(run("boom").status).toBe(500);
    expect(log.error.mock.calls[0][0].err).toBeInstanceOf(Error);
  });

  it("omits requestId outside a request context", () => {
    const log = { warn: jest.fn(), error: jest.fn() };
    const res = { headersSent: false, status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = { switchToHttp: () => ({ getRequest: () => ({ method: "GET", originalUrl: "/" }), getResponse: () => res }) } as unknown as ArgumentsHost;
    new ApiExceptionFilter(log as unknown as Logger).catch(new ForbiddenException(), host);
    expect(res.json).toHaveBeenCalledWith({ statusCode: 403, error: "Forbidden", message: "Forbidden" });
  });

  it("does not write a second response when headers were already sent", () => {
    const { run, res } = harness(true);
    run(new Error("late"));
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
  });
});

describe("reasonPhrase", () => {
  it("names standard codes and falls back for unknown ones", () => {
    expect(reasonPhrase(415)).toBe("Unsupported Media Type");
    expect(reasonPhrase(599)).toBe("Internal Server Error");
    expect(reasonPhrase(499)).toBe("Error");
  });
});

describe("bodyParserErrors", () => {
  const forward = (err: unknown) => {
    const next = jest.fn() as unknown as NextFunction & jest.Mock;
    bodyParserErrors()(err, {} as Request, {} as Response, next);
    return next.mock.calls[0][0] as unknown;
  };
  const parserError = (type: string, status: number, message: string) => Object.assign(new Error(message), { type, status, expose: true });

  it("replaces a JSON parse error with a fixed 400 that does not echo the body", () => {
    const mapped = forward(Object.assign(new SyntaxError(`Unexpected token 'p', "password=hunter2" is not valid JSON`), { type: "entity.parse.failed", status: 400, expose: true }));
    expect(mapped).toBeInstanceOf(BadRequestException);
    expect((mapped as HttpException).message).toBe("Malformed JSON in request body");
  });

  it("maps a too-large body to 413 and other client parser errors to their status", () => {
    expect((forward(parserError("entity.too.large", 413, "request entity too large")) as HttpException).getStatus()).toBe(413);
    const charset = forward(parserError("charset.unsupported", 415, 'unsupported charset "UTF-7"')) as HttpException;
    expect(charset.getStatus()).toBe(415);
    expect(charset.message).toBe("Unsupported Media Type");
  });

  it("passes HttpExceptions and unknown errors through unchanged", () => {
    const http = new NotFoundException();
    expect(forward(http)).toBe(http);
    const internal = new Error("stream failure");
    expect(forward(internal)).toBe(internal);
    expect(forward("x")).toBe("x");
  });
});
