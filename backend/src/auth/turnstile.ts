import { applyDecorators, CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

// Cloudflare Turnstile (2026-11-28): a bot check on the public credential forms — register, login,
// password-reset request — so a script can't mass-create accounts or guess passwords from many IPs
// (the per-IP throttles only slow one address down). The browser solves an (usually invisible)
// challenge and sends the one-time token in the `X-Turnstile-Token` header; this guard confirms it
// with Cloudflare's siteverify API before the handler runs.
//
// Enforced only when BOTH `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set: the frontend gets
// the site key from `GET /auth/turnstile` (same condition), so the two sides can never disagree — a
// secret without a site key would otherwise lock everyone out. Dev, CI and the e2e suite run without
// keys. Both are read per request, so tests can switch it on and off.

export const TURNSTILE_HEADER = 'x-turnstile-token';
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048; // Cloudflare's documented maximum
const TURNSTILE_ACTION = 'turnstile:action';
export const TURNSTILE_FAILED = 'Security check failed. Please try again.';

/** The public site key when Turnstile is switched on, else null. */
export function turnstileSiteKey(): string | null {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim();
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  return siteKey && secret ? siteKey : null;
}

export interface SiteverifyResult {
  success: boolean;
  action?: string;
  hostname?: string;
  'error-codes'?: string[];
}

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger('Turnstile');

  /** Cloudflare's verdict, or null when Cloudflare couldn't be asked (network error / timeout / 5xx). */
  async siteverify(token: string, remoteIp: string | undefined): Promise<SiteverifyResult | null> {
    const body = new URLSearchParams({ secret: process.env.TURNSTILE_SECRET_KEY?.trim() ?? '', response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    try {
      const res = await fetch(SITEVERIFY_URL, { method: 'POST', body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) {
        this.logger.warn(`siteverify answered HTTP ${res.status}`);
        return null;
      }
      return (await res.json()) as SiteverifyResult;
    } catch (err) {
      this.logger.warn(`siteverify unreachable: ${(err as Error).name}`);
      return null;
    }
  }

  /**
   * true = let the request through. A missing, malformed, rejected or wrong-form token is refused.
   * If Cloudflare itself can't be reached the request is let through (logged): the site is served by
   * Cloudflare anyway, and the per-IP throttles still apply — better than locking every visitor out
   * of their account over a network blip between this server and Cloudflare.
   */
  async check(token: string | undefined, remoteIp: string | undefined, action: string): Promise<boolean> {
    if (!token || token.length > MAX_TOKEN_LENGTH) return false;
    const result = await this.siteverify(token, remoteIp);
    if (result === null) return true;
    if (!result.success) {
      this.logger.log(`token refused (${action}): ${(result['error-codes'] ?? []).join(',') || 'no code'}`);
      return false;
    }
    // A token solved on a different form (e.g. the login widget's token sent to register) is refused.
    if (result.action && result.action !== action) return false;
    return true;
  }
}

@Injectable()
export class TurnstileGuard implements CanActivate {
  constructor(
    private readonly turnstile: TurnstileService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!turnstileSiteKey()) return true;
    const action = this.reflector.get<string>(TURNSTILE_ACTION, context.getHandler()) ?? '';
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers[TURNSTILE_HEADER];
    const token = typeof header === 'string' ? header : undefined;
    if (await this.turnstile.check(token, req.ip, action)) return true;
    throw new ForbiddenException(TURNSTILE_FAILED);
  }
}

/** Require a solved Turnstile challenge for this route; `action` must match the widget's action. */
export const RequireTurnstile = (action: string) => applyDecorators(SetMetadata(TURNSTILE_ACTION, action), UseGuards(TurnstileGuard));
