#!/bin/sh
# Per-IP limits on the published web ports (80/443), applied in Docker's DOCKER-USER chain because
# Docker-published ports bypass ufw. Idempotent: flushes our own chain and rebuilds it. Run at boot
# by wavehub-firewall.service (after docker.service). Installed by deploy/host/install.sh.
#
# Limits are generous on purpose: a browser uses a handful of HTTP/2 connections, and Georgian
# mobile carriers put many customers behind one CGNAT address.
#   - more than 200 simultaneous connections from one IP  -> new ones are reset
#   - more than 40 new connections/second from one IP (burst 200) -> dropped
#
# Cloudflare's own addresses skip these limits (behind Cloudflare every visitor arrives from them;
# Cloudflare does the per-visitor limiting). Set CF_ONLY=1 to refuse web traffic from anyone else
# once the site is fully behind Cloudflare (origin lockdown) — see docs/DEPLOY.md.
set -eu
IFACE="${WAN_IFACE:-ens3}"
CHAIN=WAVEHUB-WEB

CF_RANGES="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22"

iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"
for r in $CF_RANGES; do iptables -A "$CHAIN" -s "$r" -j RETURN; done
if [ "${CF_ONLY:-0}" = 1 ]; then
  iptables -A "$CHAIN" -j DROP
  echo "origin locked to Cloudflare"
fi
iptables -A "$CHAIN" -p tcp -m connlimit --connlimit-above 200 --connlimit-mask 32 \
  -j REJECT --reject-with tcp-reset
iptables -A "$CHAIN" -p tcp -m hashlimit --hashlimit-name wavehub-web --hashlimit-mode srcip \
  --hashlimit-above 40/second --hashlimit-burst 200 --hashlimit-htable-expire 60000 -j DROP
iptables -A "$CHAIN" -j RETURN

# Jump only for NEW inbound connections from the internet to the web ports (not container egress).
RULE="-i $IFACE -p tcp -m multiport --dports 80,443 -m conntrack --ctstate NEW -j $CHAIN"
# shellcheck disable=SC2086
iptables -C DOCKER-USER $RULE 2>/dev/null || iptables -I DOCKER-USER 1 $RULE
echo "wavehub web limits applied on $IFACE"
