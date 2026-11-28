#!/bin/sh
# Saves the Cloudflare Turnstile keys in .env (replacing any old pair) and restarts the backend, which
# switches the bot check on (backend/src/auth/CLAUDE.md). Keys: Cloudflare dashboard -> Turnstile ->
# "WaveHub". The secret is typed hidden and never echoed. Run on the server:
#   cd /opt/wavehub && sh scripts/set-turnstile-keys.sh
set -eu
cd "$(dirname "$0")/.."
[ -f .env ] || { echo ".env not found in $(pwd)"; exit 1; }

printf 'Turnstile Site key: '
read -r site
trap 'stty echo 2>/dev/null || true' EXIT INT TERM
printf 'Turnstile Secret key (typing is hidden): '
stty -echo
read -r secret
stty echo
echo

for value in "$site" "$secret"; do
  case "$value" in
    '' | *[!0-9A-Za-z_-]*) echo "That doesn't look like a Turnstile key - nothing was changed."; exit 1 ;;
  esac
done
[ "$site" != "$secret" ] || { echo "Site key and Secret key are the same - nothing was changed."; exit 1; }

tmp=$(mktemp)
grep -Ev '^TURNSTILE_(SITE|SECRET)_KEY=' .env > "$tmp" || true
printf 'TURNSTILE_SITE_KEY=%s\nTURNSTILE_SECRET_KEY=%s\n' "$site" "$secret" >> "$tmp"
cat "$tmp" > .env # rewrite in place: .env keeps its owner and 600 mode
rm -f "$tmp"

docker compose up -d backend
echo "Turnstile keys saved and the backend restarted - the bot check is on."
