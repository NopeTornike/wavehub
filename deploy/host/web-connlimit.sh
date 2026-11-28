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
# !! When the site moves behind Cloudflare, every visitor arrives from a few Cloudflare IPs: these
# !! per-IP limits must then be removed (or only allow Cloudflare ranges) — see docs/DEPLOY.md.
set -eu
IFACE="${WAN_IFACE:-ens3}"
CHAIN=WAVEHUB-WEB

iptables -N "$CHAIN" 2>/dev/null || iptables -F "$CHAIN"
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
