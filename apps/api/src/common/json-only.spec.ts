import { HttpException } from "@nestjs/common";
import type { Request, Response } from "express";
import { jsonBodiesOnly } from "./json-only";

function call(method: string, headers: Record<string, string>) {
  const req = { method, headers, is: (type: string) => (headers["content-type"]?.startsWith(type) ? type : false) } as unknown as Request;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response & { status: jest.Mock };
  const next = jest.fn();
  jsonBodiesOnly()(req, res, next);
  return { next, res };
}

describe("jsonBodiesOnly", () => {
  it("passes JSON bodies, bodiless mutations, and reads", () => {
    for (const { next } of [
      call("POST", { "content-type": "application/json", "content-length": "2" }),
      call("POST", {}),
      call("GET", { "content-type": "text/plain", "content-length": "5" }),
    ]) {
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith();
    }
  });

  it.each(["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain"])("refuses a %s body with 415", (type) => {
    const { next, res } = call("POST", { "content-type": type, "content-length": "10" });
    // The refusal is handed to the error pipeline (which writes the ApiError envelope), never to a route.
    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0] as HttpException;
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(415);
    expect(res.status).not.toHaveBeenCalled();
    const chunked = call("PUT", { "content-type": type, "transfer-encoding": "chunked" }).next;
    expect((chunked.mock.calls[0][0] as HttpException).getStatus()).toBe(415);
  });
});
