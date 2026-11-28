import { CallHandler, ExecutionContext, NestInterceptor, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { Observable, tap } from 'rxjs';

// Lets Cloudflare keep a public GET response for a few seconds (2026-11-28: the owner wanted page
// changes to stay fast during a 1-2 hour flood; every in-site navigation waited 120-315 ms per API
// call on the origin). Cloudflare's Cache Rule "Cache public API data (flood shield)" makes /api/*
// GETs eligible, but only a response carrying this header is ever stored — so it is the ONE switch.
//
// ONLY for routes whose answer is identical for every visitor: no AuthGuard, no @CurrentUserId,
// no @Req (listings/:id and coaches/:id read the request for view counts), no per-user fields.
// Cloudflare ignores the session cookie when it serves a cached copy, so a per-user answer marked
// here would be shown to everyone.
//
// Set on success only (an error never gets it). max-age=0 keeps browsers asking every time;
// stale-while-revalidate lets a browser and the edge show the previous copy while they refresh;
// stale-if-error lets Cloudflare keep serving the last good copy for an hour if the server is down.
export const EDGE_CACHE_SHORT = 15; // data people change: listings, stats, tournaments, banners, text
export const EDGE_CACHE_LONG = 60; // near-static: categories, games, platform timings/features

export class EdgeCacheInterceptor implements NestInterceptor {
  constructor(private readonly seconds: number) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      tap(() => {
        const res = context.switchToHttp().getResponse<Response>();
        if (res.headersSent) return;
        res.setHeader(
          'Cache-Control',
          `public, max-age=0, s-maxage=${this.seconds}, stale-while-revalidate=${this.seconds}, stale-if-error=3600`,
        );
      }),
    );
  }
}

export const EdgeCache = (seconds: number) => UseInterceptors(new EdgeCacheInterceptor(seconds));
