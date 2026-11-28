import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { UserStatus } from '@wavehub/shared-types';
import { SESSION_COOKIE_NAME, SessionService } from './session.service';
import { UsersService } from '../users/users.service';

// Verifies the session cookie's signature/expiry, then does one lightweight status lookup
// (id + status only, not a full user row) to reject a suspended/banned account immediately rather
// than waiting out the JWT's 7-day expiry — a ban is meaningless if a banned user's existing
// session keeps working. This was a deliberate "not yet" gap (see auth/CLAUDE.md's prior note)
// until admin suspend/ban became a real, reachable action; now that it is, an already-issued
// session must not be able to outlive it. There is still no way to revoke ONE specific session
// early (e.g. "log out this device") — this only catches the suspended/banned case.
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const token = request.cookies?.[SESSION_COOKIE_NAME];

    if (!token) {
      throw new UnauthorizedException('Not authenticated');
    }

    let userId: string;
    let issuedAt = 0;
    try {
      const payload = this.sessions.verify(token);
      userId = payload.sub;
      issuedAt = payload.iat ?? 0;
    } catch {
      throw new UnauthorizedException('Session expired or invalid');
    }

    const user = await this.users.findStatusById(userId);
    // A validly-signed cookie whose user row no longer exists (e.g. a deleted account) is a stale
    // session, not a suspension — 401 so the client re-prompts login instead of showing a
    // misleading "suspended or banned" message for something that isn't either.
    if (!user) {
      throw new UnauthorizedException('Session expired or invalid');
    }
    // Revoked by a password reset or "log out on all devices" (iat is whole seconds).
    if (user.sessionsValidAfter && issuedAt < Math.floor(user.sessionsValidAfter.getTime() / 1000)) {
      throw new UnauthorizedException('Session expired or invalid');
    }
    if (user.status === UserStatus.Suspended || user.status === UserStatus.Banned) {
      throw new ForbiddenException('Account suspended or banned');
    }

    request.userId = userId;
    request.userStatus = user.status;
    // Best-effort presence stamp for the "N online" count — never allowed to fail the request.
    this.users.touchLastSeen(userId).catch(() => undefined);
    return true;
  }
}
