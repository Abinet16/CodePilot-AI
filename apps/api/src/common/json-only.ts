import { UnsupportedMediaTypeException } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True when the request carries a body, whatever its declared type (the same test `type-is` uses). */
function hasBody(req: Request): boolean {
  return req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0;
}

/**
 * Refuses request bodies that are not JSON. A cross-site HTML form can only
 * send urlencoded, multipart, or plain-text bodies, and a cross-site script
 * cannot send JSON without a CORS preflight, so JSON-only bodies close the
 * route the SameSite cookie leaves to same-site attackers and older browsers.
 * Bodiless mutations (cancel, logout) are unaffected. The refusal goes to
 * Nest's error handling, so it gets the shared error envelope.
 */
export function jsonBodiesOnly() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method) || !hasBody(req) || req.is("application/json")) {
      next();
      return;
    }
    next(new UnsupportedMediaTypeException("Request bodies must be application/json"));
  };
}
