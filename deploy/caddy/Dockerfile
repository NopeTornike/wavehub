# Caddy + the rate_limit plugin (github.com/mholt/caddy-ratelimit, by Caddy's author), added
# 2026-11-28 after an HTTP flood OOM-killed stock Caddy: requests over the per-IP / total limits in
# deploy/Caddyfile get an instant 429 instead of queueing in memory. Both versions are pinned — bump
# them together and rebuild (`docker compose build caddy`).
FROM caddy:2.11.4-builder-alpine AS builder
RUN xcaddy build v2.11.4 --with github.com/mholt/caddy-ratelimit@v0.1.0

FROM caddy:2.11.4-alpine
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
