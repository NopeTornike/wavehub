#!/bin/sh
# Host hardening for the production VPS (2026-11-28). Run from /opt/wavehub: sudo deploy/host/install.sh
# Safe to re-run. See docs/DEPLOY.md "Host hardening".
set -eu
cd "$(dirname "$0")"
install -m 0644 fail2ban-wavehub.local /etc/fail2ban/jail.d/wavehub.local
fail2ban-client -t >/dev/null
systemctl restart fail2ban
install -m 0644 sshd-wavehub.conf /etc/ssh/sshd_config.d/00-wavehub-hardening.conf
sshd -t
systemctl reload ssh
install -m 0644 sysctl-wavehub.conf /etc/sysctl.d/90-wavehub.conf
sysctl -q -p /etc/sysctl.d/90-wavehub.conf
install -m 0644 wavehub-firewall.service /etc/systemd/system/wavehub-firewall.service
systemctl daemon-reload
systemctl enable -q wavehub-firewall.service
systemctl restart wavehub-firewall.service
echo "host hardening installed"
