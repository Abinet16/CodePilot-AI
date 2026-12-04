import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, createParamDecorator } from "@nestjs/common";
import type { Request } from "express";
import { SESSION_COOKIE, parseCookies } from "../common/cookies";
import { SessionService } from "./session.service";

export interface AuthUser {
  id: string;
  githubLogin: string;
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
}

type ResolvedSession = Awaited<ReturnType<SessionService["resolve"]>>;

const RESOLVED_SESSION = Symbol("resolvedSession");

/**
 * The request's session, looked up at most once per request: the global rate
 * limiter needs it (to key limits by user) before SessionGuard runs, and both
 * share this result. Null without a cookie or for an invalid, expired, or
 * revoked one.
 */
export function resolveRequestSession(req: Request, sessions: SessionService): Promise<ResolvedSession> {
  const memo = req as Request & { [RESOLVED_SESSION]?: Promise<ResolvedSession> };
  if (!memo[RESOLVED_SESSION]) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    memo[RESOLVED_SESSION] = token ? sessions.resolve(token) : Promise.resolve(null);
  }
  return memo[RESOLVED_SESSION];
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const session = await resolveRequestSession(req, this.sessions);
    if (!session) throw new UnauthorizedException();
    req.authUser = { id: session.user.id, githubLogin: session.user.githubLogin };
    return true;
  }
}

/** The authenticated user. Only valid on routes protected by SessionGuard. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
  const user = context.switchToHttp().getRequest<AuthedRequest>().authUser;
  if (!user) throw new UnauthorizedException();
  return user;
});
