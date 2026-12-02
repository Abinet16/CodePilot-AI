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
    expect(call("POST", { "content-type": "application/json", "content-length": "2" }).next).toHaveBeenCalled();
    expect(call("POST", {}).next).toHaveBeenCalled();
    expect(call("GET", { "content-type": "text/plain", "content-length": "5" }).next).toHaveBeenCalled();
  });

  it.each(["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain"])("refuses a %s body with 415", (type) => {
    const { next, res } = call("POST", { "content-type": type, "content-length": "10" });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(415);
    expect(call("PUT", { "content-type": type, "transfer-encoding": "chunked" }).next).not.toHaveBeenCalled();
  });
});
