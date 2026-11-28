# Deploying WaveHub to a single Ubuntu 24.04 VPS

Target: one server running Docker Compose — **Caddy** (automatic HTTPS) in front of the **Next.js
frontend** (`/`), the **NestJS backend** (`/api`), and **PostgreSQL 16**, all on a private Docker
network. Only ports 80/443 are exposed. (**Production since 2026-11-28:** no web port at all — Cloudflare
→ Cloudflare Tunnel → Caddy over HTTP on the private network; see "Cloudflare Tunnel" below. Sections
0-5 still describe the original direct setup, which is also the rollback.) One domain serves everything, so there is no CORS and the
session cookie is scoped to a single host.

> **Honesty note.** The Dockerfiles, compose file, Caddyfile and scripts below were written and
> statically checked in an environment with **no Docker daemon and no Caddy binary**. The compiled
> backend, the migration-on-boot command, and `/health` were exercised for real against Postgres,
> and CI (`.github/workflows/ci.yml`, job `docker`) builds both images and boots Postgres + backend
> on every PR — but **the first real `docker compose up` on your server is the first end-to-end run
> of the full stack, including Caddy and certificate issuance.** Do it on a staging domain first if
> you can, and read `docs/LAUNCH_CHECKLIST.md` before going live.

Sizing: 2 vCPU / 4 GB RAM / 40 GB disk is comfortable (the frontend image build is the RAM spike —
add 2 GB swap if you have less than 4 GB). All commands below run on the server as a sudo-capable
non-root user.

---

## 0. Before you touch the server

You need (see the owner-only list in `docs/LAUNCH_CHECKLIST.md`):

- A domain, with an **A record (and AAAA if you have IPv6)** pointing at the server's IP. Wait for
  DNS to propagate (`dig +short your-domain`) *before* step 6, otherwise Let's Encrypt issuance
  fails and can rate-limit you.
- A **Resend** account with your sending domain verified (or another decision on email — see
  `backend/src/email/CLAUDE.md`). Without working email nobody can verify an account and log in.
- (Optional) an S3-compatible bucket if you don't want uploads on the server's disk.
- (Later) Bank of Georgia production credentials.

## 1. Base system and firewall

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install ufw fail2ban unattended-upgrades git curl

# Firewall: SSH + web (TCP) only. No 443/udp: HTTP/3 is off since the 2026-11-27 UDP flood.
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose

# Automatic security updates + brute-force protection for SSH.
sudo dpkg-reconfigure -plow unattended-upgrades
sudo systemctl enable --now fail2ban
```

Harden SSH in a drop-in that sorts **before** any cloud-init-provided one (see the gotcha below) —
`/etc/ssh/sshd_config.d/00-wavehub-hardening.conf`, **after confirming your key works in a second
terminal**:

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
X11Forwarding no
AllowTcpForwarding no
MaxAuthTries 3
ClientAliveInterval 300
ClientAliveCountMax 2
```

`sudo sshd -t && sudo systemctl reload ssh` (the `-t` syntax-checks the config first — never reload
a config you haven't checked, on a connection you can't afford to lose).

> **Gotcha, found deploying this exact server**: some providers' cloud images (OVH's does) ship
> their own `NN-cloud-init.conf` drop-in that sets `PasswordAuthentication yes` — sshd's `Include`
> processes `sshd_config.d/*.conf` in filename order and the **first** occurrence of a directive
> wins, so a `99-*.conf` sorts *after* a `50-cloud-init.conf` and silently loses. Name your drop-in
> `00-*.conf` so it's read first, and verify with `sudo sshd -T | grep passwordauthentication` —
> it must say `no`, not just "the file I wrote says no."

> ufw does **not** filter ports that Docker publishes. That is why `docker-compose.yml` publishes
> only Caddy's 80/443 and nothing else — never add `ports:` to `postgres`, `backend` or `frontend`.

Optional swap (small servers):

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 2. Install Docker Engine + Compose plugin

From Docker's official apt repository (not the distro `docker.io` package):

```bash
sudo apt -y install ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"   # log out/in afterwards
docker compose version
```

Docker starts on boot, and every service in the compose file has `restart: unless-stopped`, so the
stack comes back after a reboot.

## 3. Get the code

```bash
sudo mkdir -p /opt/wavehub && sudo chown "$USER": /opt/wavehub
git clone <your-repo-url> /opt/wavehub
cd /opt/wavehub
git checkout <the release branch/tag you are deploying>
```

## 4. Configure the environment

```bash
cp .env.production.example .env
chmod 600 .env
# Generate secrets — a different value for each:
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # KEY_ENCRYPTION_SECRET
openssl rand -hex 24   # POSTGRES_PASSWORD
nano .env              # fill in DOMAIN, ACME_EMAIL, URLs, secrets, email provider, ...
```

`.env.production.example` documents every variable. Things that bite:

- All URLs must be `https://`, and `BACKEND_PUBLIC_URL` / `NEXT_PUBLIC_API_URL` end in `/api`.
- The backend **refuses to boot** in production with a dev/placeholder/short secret, a missing
  `TRUST_PROXY`, an `http://` URL, `TYPEORM_SYNC=true`, or an unset `EMAIL_PROVIDER`. The error
  lists every problem at once (`docker compose logs backend`).
- **Back up `.env` — above all `KEY_ENCRYPTION_SECRET` — to a password manager, separately from the
  database backups.** Without it every stored Steam/digital key is permanently unreadable.
- `NEXT_PUBLIC_API_URL` is baked into the frontend at build time.

## 5. Build and start

```bash
docker compose build
docker compose up -d
docker compose ps            # all services should reach "healthy"
docker compose logs -f backend
```

On start the backend container runs `migration:run` from the compiled data source (creating the
whole schema on first boot, applying new migrations on later ones), then starts the API. If a
migration fails the container exits and restarts until you fix it — the schema is never served
half-migrated.

Caddy obtains the certificate on the first request to your domain; watch
`docker compose logs -f caddy` for `certificate obtained successfully`.

## 5b. Self-hosted SMTP (alternative to Resend)

Skip this section if using `EMAIL_PROVIDER=resend`. Running your own mail server gets you real email
without a third-party account, but **deliverability is on you** — without every piece below, most of
what you send lands in spam or gets rejected outright by Gmail/Outlook. This is genuinely more
fragile than a dedicated provider; only do it if you have a specific reason to avoid one.

**Prerequisite**: confirm outbound port 25 isn't blocked — `timeout 5 bash -c '</dev/tcp/smtp.gmail.com/25' && echo open || echo blocked`.
Some cloud providers block it by default and require a support ticket to open it (OVH does not, as
of writing).

1. **Install Postfix + OpenDKIM** (host-level, not in Docker — needs to bind to a privileged-ish
   port range other services shouldn't share, and DKIM key material shouldn't live in an image):
   ```bash
   sudo apt -y install postfix opendkim opendkim-tools mailutils
   # postfix installer prompts: "Internet Site", mailname = your domain
   ```

2. **Configure Postfix to relay only from this server's own Docker network — never a public open
   relay.** `docker-compose.yml` pins the compose network to `172.28.0.0/16` (gateway
   `172.28.0.1`) specifically so this step has a fixed, known address instead of whatever Docker
   would otherwise auto-assign — see that file's `networks:` block for why that matters (the
   gotcha in step 6 below is exactly what happens if you skip pinning it):
   ```bash
   sudo postconf -e "myhostname = mail.your-domain"
   sudo postconf -e "mydomain = your-domain"
   sudo postconf -e "myorigin = your-domain"
   # Only loopback + the pinned docker bridge gateway — never the public interface. Sending only,
   # never receiving; ufw already has no rule for 25 either, so it's unreachable from the internet
   # twice over.
   sudo postconf -e "inet_interfaces = 127.0.0.1, 172.28.0.1"
   sudo postconf -e "inet_protocols = ipv4"
   sudo postconf -e "mydestination = localhost"
   sudo postconf -e "mynetworks = 127.0.0.0/8, 172.28.0.0/16"
   sudo postconf -e "smtpd_relay_restrictions = permit_mynetworks, reject_unauth_destination"
   sudo postconf -e "smtp_tls_security_level = may"
   sudo postconf -e "smtpd_tls_security_level = may"
   sudo postconf -e "milter_default_action = accept"
   sudo postconf -e "milter_protocol = 6"
   sudo postconf -e "smtpd_milters = inet:127.0.0.1:8891"
   sudo postconf -e "non_smtpd_milters = inet:127.0.0.1:8891"
   ```

   **`ufw` blocks this hop too, by default, silently.** `ufw`'s default-deny-incoming policy
   applies to traffic arriving on the Docker bridge interface, not just the public one — a
   container connecting to a host-listening port (like Postfix here) counts as "incoming" from
   `ufw`'s point of view and gets dropped with no error either side sees, only a UFW BLOCK line in
   `/var/log/ufw.log` if you go looking. Allow exactly this one hop, nothing wider:
   ```bash
   sudo ufw allow from 172.28.0.0/16 to any port 25 proto tcp comment 'backend -> local Postfix relay'
   ```

3. **Generate a DKIM key and wire up OpenDKIM.** Three gotchas that will otherwise cost you an hour:
   the key directory must be owned by the `opendkim` user with no group/other write bit or the
   daemon refuses to trust it as "unsafe"; `opendkim.conf` needs an explicit `UserID opendkim:opendkim`
   or it never drops root privileges and the same "unsafe" check trips again; and it needs an explicit
   `PidFile` matching systemd's `PIDFile=` or the service times out waiting for a PID file that gets
   written somewhere systemd never looks.
   ```bash
   sudo mkdir -p /etc/opendkim/keys/your-domain
   cd /etc/opendkim/keys/your-domain
   sudo opendkim-genkey -b 2048 -d your-domain -s wh2026 -v
   sudo chown -R opendkim:opendkim /etc/opendkim/keys
   sudo chmod 750 /etc/opendkim/keys /etc/opendkim/keys/your-domain
   sudo chmod 640 /etc/opendkim/keys/your-domain/wh2026.private

   sudo tee /etc/opendkim.conf > /dev/null <<'EOF'
   Domain                  your-domain
   KeyFile                 /etc/opendkim/keys/your-domain/wh2026.private
   Selector                wh2026
   Socket                  inet:8891@127.0.0.1
   PidFile                 /run/opendkim/opendkim.pid
   Syslog                  yes
   UMask                   022
   Mode                    sv
   UserID                  opendkim:opendkim
   SubDomains              no
   AutoRestart             yes
   AutoRestartRate         10/1h
   OversignHeaders         From
   EOF
   echo 'd /run/opendkim 0750 opendkim opendkim -' | sudo tee /etc/tmpfiles.d/opendkim.conf
   sudo systemd-tmpfiles --create /etc/tmpfiles.d/opendkim.conf
   ```

   **Fourth gotcha, easy to miss because nothing errors**: without `InternalHosts`, OpenDKIM
   treats the backend container's IP as an untrusted external sender and silently declines to
   sign on its behalf (correct default — it's refusing to become an open DKIM-signing relay for
   arbitrary senders) — you'll see mail actually deliver (Postfix logs `status=sent`) but every
   message arrives unsigned, and a spam checker will flag it as "not fully authenticated." Fix:
   ```bash
   sudo tee /etc/opendkim/TrustedHosts > /dev/null <<'EOF'
   127.0.0.1
   localhost
   172.28.0.0/16
   *.your-domain
   EOF
   sudo chown opendkim:opendkim /etc/opendkim/TrustedHosts
   sudo sed -i '/^Domain/a InternalHosts            /etc/opendkim/TrustedHosts' /etc/opendkim.conf
   sudo systemctl restart opendkim postfix
   sudo systemctl is-active opendkim postfix   # both must say "active"
   cat /etc/opendkim/keys/your-domain/wh2026.txt   # the DKIM DNS record, see step 4
   ```

   **Fifth gotcha, only shows up on an actual reboot, not a manual `restart`**: Debian/Ubuntu's
   `postfix.service` unit is a no-op wrapper (`Type=oneshot`, `ExecStart=/bin/true`) — the real
   daemon is started by `/usr/sbin/postfix start` from elsewhere, and on this setup that script's
   own exit code is unreliable (it can report failure — or, from `postfix status`, "not running"
   — while the daemon is actually up and listening fine). Trusted at face value, this means a real
   reboot can leave systemd believing postfix started when the mail daemon never actually launched
   (found by literally rebooting and checking — `systemctl status` said "active", `ps aux` showed
   nothing). **Sixth gotcha, the same reboot (2026-11-06, after an OVH hypervisor restart)**: postfix
   can start before Docker has created the `172.28.0.1` bridge and dies with `fatal: parameter
   inet_interfaces: no local interface found for 172.28.0.1` — every email then fails with
   `ECONNREFUSED 172.28.0.1:25` and is dropped after the backend's retries. Fix: order the unit after
   Docker, wait for the bridge address, then verify the real listening socket instead of trusting
   the script's exit code. Write both files locally and `scp` them up (an inline heredoc over `ssh`
   with nested quotes truncated the wrapper once), then `sudo install` them:
   ```bash
   # /usr/local/sbin/postfix-start-wrapper.sh  (mode 755)
   #!/bin/sh
   # postfix listens only on the Docker bridge address (172.28.0.1, see inet_interfaces), which exists
   # only once Docker has brought up the wavehub compose network. At boot postfix can start first and
   # die with "no local interface found for 172.28.0.1" (happened 2026-11-06), so wait for the address
   # first (up to 3 minutes), then start postfix and verify it is really listening. postfix-script's own
   # exit codes are unreliable on this host (2026-09-23), so the listening socket is the ground truth.
   i=0
   until ip -4 addr show | grep -q "inet 172\.28\.0\.1/"; do
     i=$((i + 1))
     if [ "$i" -ge 180 ]; then
       echo "docker bridge 172.28.0.1 never appeared within 180s" >&2
       exit 1
     fi
     sleep 1
   done
   /usr/sbin/postfix start >/dev/null 2>&1 || true
   for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
     if ss -tln | grep -q "172\.28\.0\.1:25"; then
       exit 0
     fi
     sleep 1
   done
   echo "postfix did not come up listening on 172.28.0.1:25 within 15s" >&2
   exit 1
   ```
   ```ini
   # /etc/systemd/system/postfix.service.d/override.conf
   [Unit]
   After=docker.service network-online.target
   Wants=docker.service network-online.target

   [Service]
   Type=oneshot
   RemainAfterExit=yes
   TimeoutStartSec=240
   ExecStart=
   ExecStart=/usr/local/sbin/postfix-start-wrapper.sh
   ExecStop=/usr/sbin/postfix stop
   ExecReload=/usr/sbin/postfix reload
   ```
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl reset-failed postfix.service postfix@-.service
   sudo systemctl restart postfix
   ```
   **Verify this by actually rebooting**, not just `systemctl restart` — the failure mode only
   shows up across a real cold boot: `sudo reboot`, wait, then `systemctl is-active postfix` AND
   `sudo ss -tlnp | grep :25` (both must be true; don't trust the first alone).

4. **Add three DNS TXT records** (the `p=` value is every quoted chunk from `wh2026.txt`
   concatenated, no spaces):
   | Host | Value |
   |---|---|
   | `@` | `v=spf1 ip4:<this-server's-IP> -all` |
   | `wh2026._domainkey` | `v=DKIM1; h=sha256; k=rsa; p=<the concatenated key>` |
   | `_dmarc` | `v=DMARC1; p=quarantine; rua=mailto:you@your-domain; pct=100` |

5. **Set the PTR (reverse DNS) record** for the server's IP to `mail.your-domain` — in your VPS
   provider's control panel, not DNS. A mismatched or default PTR (e.g. `vps-xxxx.provider.net`) is
   one of the strongest spam signals there is; SPF/DKIM alone won't save you without it.

6. **Point the backend at it.** `docker-compose.yml`'s `backend` service has a **static**
   `extra_hosts: host.docker.internal:172.28.0.1` entry:
   ```
   EMAIL_PROVIDER=smtp
   SMTP_HOST=host.docker.internal
   SMTP_PORT=25
   SMTP_SECURE=false
   # SMTP_USER / SMTP_PASSWORD stay empty — mynetworks trusts the docker subnet, no auth needed.
   EMAIL_FROM="WaveHub <no-reply@your-domain>"
   ```
   `docker compose up -d backend` (no rebuild needed for an env-only change).

   > **Gotcha, found running this exact setup**: Docker's `extra_hosts: host.docker.internal:
   > host-gateway` special value resolves to the gateway of Docker's own **default** bridge
   > network (typically `172.17.0.1`), not necessarily the gateway of the specific compose
   > network your containers are actually attached to — and a container isn't attached to the
   > default bridge at all unless something explicitly puts it there. The result: every SMTP send
   > timed out silently (caught by `EmailService`'s own never-throw design, so nothing looked
   > broken until someone actually checked whether an email arrived — see step 7, don't skip it).
   > Fix: pin the compose network's subnet explicitly (already done in `docker-compose.yml`) and
   > point `extra_hosts` at that pinned gateway's literal IP instead of the `host-gateway` alias.
   > If you ever change the pinned subnet, update both places together.

7. **Actually test delivery**, don't assume it worked because Postfix accepted the message locally —
   [mail-tester.com](https://www.mail-tester.com) gives you a throwaway `@srv1.mail-tester.com`
   address; register a real (throwaway) account on your own site using that address as the email,
   so the test exercises the real code path (`EmailService` → nodemailer → Postfix → real MX), not
   a hand-sent message. Then load `mail-tester.com/<your-test-id>` for a real SPF/DKIM/DMARC/
   blocklist/spam score — this repo's own setup scored a clean 10/10 once all four gotchas above
   were fixed; a lower score almost always means one of them is still unresolved on your server,
   not that the code itself is wrong. Give SPF/DKIM/DMARC/PTR a few minutes to propagate first
   (`dig +short TXT your-domain`, `dig +short TXT wh2026._domainkey.your-domain`,
   `dig +short -x <server-ip>`).

A fresh IP with no sending history will still land in spam at first even with everything above
correct — mailbox providers build reputation over time from consistent, low-complaint sending. This
is the real, unavoidable tradeoff against a dedicated provider like Resend, which already has that
reputation built up.

## 6. Smoke test

```bash
curl -s https://your-domain/api/health        # {"status":"ok","db":"up","maintenance":false}
curl -sI https://your-domain/ | head -5       # 200, with Strict-Transport-Security
```

Then in a browser: register (you should receive a verification email), log in, browse the
marketplace, upload an image on a draft listing and confirm it displays.

**Create the first admin** — there is deliberately no API for granting staff roles; do it in the
database once, after registering and verifying that account through the UI:

```bash
docker compose exec postgres psql -U wavehub -d wavehubdb \
  -c "UPDATE users SET \"adminRole\" = 'super_admin' WHERE username = 'your-username';"
```

Then check Admin → Settings (fee %, minimum withdrawal, maintenance mode).

## 7. Backups (do this before launch, and test a restore)

`scripts/backup.sh` writes a compressed `pg_dump` and (for local storage) a tarball of the uploads
volume into `./backups`, owner-readable only, pruning files older than 14 days.

```bash
./scripts/backup.sh                       # run it once by hand and inspect ./backups
crontab -e
```

```cron
# 03:15 every day; failures are appended to the log (add a mail/monitor hook if you like)
15 3 * * * cd /opt/wavehub && ./scripts/backup.sh >> /var/log/wavehub-backup.log 2>&1
```

Uploads archives are full copies of the uploads volume (1.5 GB each on 2026-11-28, against ~1 MB per
database dump; 21 of them filled 26 GB of the 75 GB disk), so `UPLOADS_KEEP_DAYS` keeps them for fewer
days than the dumps. **Production since 2026-11-28** (the `ubuntu` user's crontab, ~75 s per run):

```cron
15 23 * * * cd /opt/wavehub && UPLOADS_KEEP_DAYS=3 PATH=/usr/bin:/bin:/usr/local/bin /bin/sh scripts/backup.sh >> backups/backup.log 2>&1
```

23:15 UTC = 03:15 Tbilisi, the quietest hour, and just before OVH's image (below), so each OVH restore
point carries a dump from 45 minutes earlier.

**Off-server copy: OVH Automated backup (production, checked 2026-11-28).** The OVH service
`vps-45aac0e3.vps.ovh.net-storage` is the VPS's **Automated backup, Standard**: OVH images the whole
VPS every day at **00:00 UTC** (04:00 Tbilisi; it was 14:00 UTC = 18:00 Tbilisi, peak traffic, until
2026-11-28 — the time is the ⋯ → Edit next to the schedule) and keeps **one restore point** (the
latest), outside the VPS's own disk. Because it is the whole disk, it also carries `/opt/wavehub/backups` (14 days of dumps), `.env`
and the Docker volumes. OVH Manager is the **US** one: `https://manager.us.ovhcloud.com` → Bare Metal
Cloud → Virtual private servers → the VPS → **Automated backup** tab (restore points, ⋯ menu).
- **Get files back** (a lost dump, one upload): ⋯ on the restore point → *Mounting* makes that
  backup's files reachable from the VPS without touching the running system (follow OVH's VPS
  automated-backup guide for where they appear); copy what you need, then unmount it.
- **Server lost or broken**: ⋯ → *Restoration* replaces the whole VPS with that image (everything since
  then is lost — take a fresh `scripts/backup.sh` first if the server still runs).
- **The gap**: one restore point means a problem noticed more than a day later is already in the
  only OVH copy. The dumps inside it still go back 14 days, but nothing survives that deleted them too.
  *Premium* (OVH's "Order Premium automated backup" on that tab) keeps 7 restore points; an
  independent copy elsewhere (no shared credentials with this server) would be the next step:

```bash
# rsync to another host (add to the same cron entry, after backup.sh)
rsync -a --delete /opt/wavehub/backups/ backupuser@other-host:/srv/wavehub-backups/
# or rclone to any S3-compatible bucket
rclone sync /opt/wavehub/backups remote:wavehub-backups
```

**Restore** (destructive; practise it on a scratch server):

```bash
docker compose stop backend frontend
./scripts/restore-db.sh backups/db-YYYYMMDD-HHMMSS.sql.gz
docker compose start backend frontend
# uploads (local storage only):
docker compose exec -T backend tar xzf - -C /data < backups/uploads-YYYYMMDD-HHMMSS.tar.gz
```

## 8. Log rotation

- **Container logs** are size-capped in `docker-compose.yml` (json-file driver, 10 MB × 5 files per
  service) — Docker rotates them itself; nothing to configure.
- **Backup log**: `/etc/logrotate.d/wavehub`

  ```
  /var/log/wavehub-backup.log {
      weekly
      rotate 8
      compress
      missingok
      notifempty
  }
  ```

- The application's access log is one JSON line per request with **no IPs, cookies, bodies or user
  identifiers** (method, path with ids collapsed, status, duration, request id). Caddy's access log
  is intentionally off. View logs with `docker compose logs --since 1h backend`.

## 9. Updating to a new version

```bash
cd /opt/wavehub
./scripts/backup.sh                         # always take a fresh backup first
git fetch --tags && git checkout <new tag/branch> && git pull --ff-only
docker compose build
docker compose up -d                        # recreates changed containers; backend runs new migrations on start
docker compose ps && curl -s https://your-domain/api/health
docker image prune -f                       # reclaim old layers
```

Migrations run before the new backend serves traffic and are forward-only in normal operation. To
roll back code *and* schema: restore the pre-update backup (section 7) and check out the previous
version. There is a brief (seconds) interruption while the backend restarts.

For risky changes turn on **maintenance mode** first (Admin → Settings): all non-admin writes get a
`503` with a friendly message while reads keep working, and the BOG payment callbacks keep being
accepted so no paid top-up is lost. Turn it off afterwards.

## 10. Operations cheat-sheet

```bash
docker compose ps                       # status + health
docker compose logs -f backend          # follow backend logs
docker compose restart backend
docker compose exec postgres psql -U wavehub -d wavehubdb     # DB shell
docker stats                            # resource use
df -h; docker system df                 # disk
```

Graceful shutdown: `docker compose stop` sends SIGTERM; the backend stops accepting requests,
lets in-flight ones finish (up to 30 s) and closes its DB pool.

### Rotating secrets

| Secret | Effect / procedure |
|---|---|
| `JWT_SECRET` | Change in `.env`, `docker compose up -d`. Everyone is logged out; nothing else breaks. |
| `POSTGRES_PASSWORD` | Postgres only applies it at first init. To rotate: `docker compose exec postgres psql -U wavehub -c "ALTER USER wavehub PASSWORD 'new'"`, then update `.env`, then `docker compose up -d`. |
| `KEY_ENCRYPTION_SECRET` | **Do not rotate** without writing a re-encryption migration — existing keys become unreadable. |
| `RESEND_API_KEY`, `S3_*`, `BOG_*` | Update `.env`, `docker compose up -d backend`. |

### Monitoring

Point an external uptime monitor (UptimeRobot, Better Stack, ...) at `https://your-domain/api/health`
— it returns `503` when the database is unreachable. Consider also disk-space and certificate-expiry
alerts (Caddy renews automatically, ~30 days before expiry).

## Optional: separate `api.` subdomain

If you prefer `api.your-domain` over the `/api` prefix: add a second site block to
`deploy/Caddyfile` that `reverse_proxy backend:4000`, set `NEXT_PUBLIC_API_URL` and
`BACKEND_PUBLIC_URL` to `https://api.your-domain`, keep `CORS_ORIGIN=https://your-domain`, and
rebuild the frontend. The session cookie is `SameSite=Lax`, which still works between
`your-domain` and `api.your-domain` (same site), but a single domain remains simpler and safer.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `docker compose up` says `set X in .env` | A required variable is empty (by design). |
| Backend restarts, logs `Refusing to start in production...` | Read the listed problems; fix `.env`. |
| Caddy can't get a certificate | DNS not pointing here yet, or ports 80/443 blocked (cloud firewall + ufw). Behind the Cloudflare Tunnel Caddy has no certificate at all (`auto_https off`) — Cloudflare holds it. |
| Cloudflare error 1033 / 530 | The tunnel is down: `docker compose ps cloudflared`, `docker compose logs --tail 50 cloudflared`, `docker compose up -d cloudflared`. |
| Site loads but login/API calls fail | `NEXT_PUBLIC_API_URL` wrong or not rebuilt (`docker compose build frontend`). |
| Registered users get no email | `EMAIL_PROVIDER=console`, unverified Resend domain, or a bad `RESEND_API_KEY` (backend logs the provider's HTTP status, never the address). |
| `EACCES` on uploads | The `uploads` volume was created root-owned by an older image: `docker compose exec -u root backend chown -R node:node /data/uploads`. |
| Everyone gets rate-limited / same IP | `TRUST_PROXY` missing, or backend port published directly (it must not be). |

## Temporarily hiding everything (2026-10-01)
On the owner's request every active/paused listing was set to `draft`, the coach to `suspended` and all
tournaments to `draft` (new `TournamentStatus.Draft`), with each item's previous status recorded in
`ops_visibility_freeze`. Restore with `scripts/visibility-restore.sql` (see its header); listings
edited while hidden go to admin review rather than straight back to live.


### Seventh gotcha: Gmail sometimes defers our mail (2026-11-08)
About 1 in 8 emails to Gmail got `421-4.7.28 … unusual rate of unsolicited mail originating from
your IP Netblock` — a reputation flag on OVH's whole address block, not on wavehubx.com (SPF, DKIM
selector `wh2026` and DMARC all pass). Postfix retried after 5–10 minutes, so those emails looked
"late". Retries are now every minute:

```bash
sudo postconf -e minimal_backoff_time=60s maximal_backoff_time=600s queue_run_delay=60s
sudo postfix reload
```

The lasting fix is sending through a provider with its own IP reputation: set `EMAIL_PROVIDER=resend`
and `RESEND_API_KEY` (backend/src/email/CLAUDE.md) after verifying the domain in Resend — needs the
owner's account.

## Incident 2026-11-27: UDP flood → Caddy OOM loop → VPS frozen
OVH's scrubbing centre logged a UDP/OTHER attack on the VPS IP from 22:11 to 23:06. Caddy's HTTP/3
(QUIC) listener on UDP 443 took the traffic and grew to 6–7 GB RSS. The kernel OOM-killed it, Docker
restarted it, and the loop starved the host: SSH and the website stopped responding, and the panel's
reboot was blocked by an automated backup. Recovered from the OVH KVM console.
Fixes: HTTP/3 off (`servers { protocols h1 h2 }` + header/body/idle timeouts in `deploy/Caddyfile`),
no `443/udp` port published, `mem_limit` / `pids_limit` on the `caddy` service, and `mem_limit` on every other service (postgres 2g, backend 1.5g, frontend 1g). On the host the ufw `443/udp` allow rule was removed; also
drop inbound UDP with ufw (nothing here serves UDP), and optionally enable OVH's Network Firewall for
the IP with a UDP drop rule so the traffic never reaches the VPS.

**OVH Edge Network Firewall (enabled 2026-11-28, IPv4 51.195.201.222 only).** OVH Manager → Bare Metal
Cloud → Network → IP → the IP's ⋯ → Configure the Edge Network Firewall. Rules (filtered at OVH's edge,
before traffic reaches the VPS):

| Priority | Action | Protocol | Port / option | Why |
|---|---|---|---|---|
| 0 | Authorise | TCP | TCP status `established` | replies to the server's own outbound connections (BOG, Resend, SMTP, apt, image pulls) |
| 1 | Authorise | TCP | dest 22 | SSH |
| 2 | Authorise | TCP | dest 80 | HTTP (ACME + redirect) |
| 3 | Authorise | TCP | dest 443 | HTTPS |
| 4 | Authorise | UDP | source 53 | DNS replies |
| 5 | Authorise | UDP | source 123 | NTP replies |
| 6 | Authorise | UDP | source 67 → dest 68 | DHCP (the VPS gets its address by DHCP) |
| 7 | Authorise | ICMP | — | ping / path MTU |
| 19 | Refuse | IPv4 | — | everything else, incl. every other UDP |

Verified after enabling: site 200 over HTTP/2, `/api/health` ok, SSH, DNS, NTP synced, backend → BOG
200, Resend 200, outbound SMTP 25 open. **A new service that needs an inbound port must get a rule
here as well as in ufw / compose, or it is silently dropped.** If something breaks, toggle the
firewall to Disabled in that page (instant) — the KVM console works regardless.

## Host hardening (2026-11-28) — `deploy/host/`
Run once on the VPS (safe to re-run): `cd /opt/wavehub && sudo deploy/host/install.sh`. It installs:
- `sshd-wavehub.conf` → `/etc/ssh/sshd_config.d/00-wavehub-hardening.conf` (2026-11-28): key-only, no root,
  only `ubuntu`, no agent/TCP/X11 forwarding, 3 tries, 20 s to log in. Port 22 stays open to the internet
  on purpose (home IPs change; a lockout would need the OVH KVM) — key-only + fail2ban covers it.
- `fail2ban-wavehub.local` → the sshd jail matches `_COMM=sshd` (Ubuntu 24.04's unit is `ssh.service`,
  so the stock jail saw 30 of ~4,200 failures), 5 tries / 10 min → 1 h ban, doubling up to a week,
  plus a `recidive` jail (3 bans a day → a week on every port).
- `sysctl-wavehub.conf` → bigger SYN backlog, 2 SYN-ACK retries, shorter FIN timeout, no ICMP
  redirects / source routing.
- `wavehub-firewall.service` → `web-connlimit.sh` at boot: per-IP limits on new connections to 80/443
  in `DOCKER-USER` (published Docker ports bypass ufw): >200 concurrent → reset, >40 new/s (burst 200)
  → drop. **Remove or rewrite these when the site moves behind Cloudflare** (all traffic then comes
  from Cloudflare's IPs).

## Cloudflare (live since 2026-11-28 05:39 +04)
DNS moved from Namecheap BasicDNS to Cloudflare (Free plan; nameservers `carter` / `rachel.ns.cloudflare.com`).
- Records: `@` and `www` A → 51.195.201.222 **Proxied** (since the tunnel: proxied CNAMEs →
  `<tunnel id>.cfargotunnel.com`, see "Cloudflare Tunnel"); `mail` A **DNS only** (SMTP can't be proxied;
  it is also the IP's PTR); the 5 Namecheap `eforward*` MX, SPF, `_dmarc`, `wh2026._domainkey` (DKIM)
  copied as-is. Namecheap email forwarding may stop with custom nameservers — if inbound
  `@wavehubx.com` mail matters, use Cloudflare Email Routing.
- Settings: SSL/TLS **Full (strict)** (Caddy kept its own Let's Encrypt cert until the tunnel), **Always
  Use HTTPS** off until the tunnel (Caddy redirected itself; kept HTTP-01 renewals working) — **on** since,
  DNSSEC on (DS at Namecheap) and CAA `issue` for letsencrypt.org / pki.goog / ssl.com / sectigo.com
  (Cloudflare's certificate authorities) since 2026-11-28, **Bot Fight Mode off** (on the free
  plan it can't be skipped for `/api/payments/bog/callback` / `/api/subscriptions/bog-callback`).
  Don't leave "Under Attack" mode on — it challenges BOG's server-to-server callbacks too.
- Real visitor IP: Caddy `trusted_proxies` (Cloudflare ranges until the tunnel; now only the
  `cloudflared` container, 172.28.0.250) + `client_ip_headers CF-Connecting-IP`,
  and `header_up X-Forwarded-For {client_ip}` to the backend (`TRUST_PROXY=1`). A forged
  CF-Connecting-IP from a non-Cloudflare address is ignored (verified: login throttle still hit the
  real IP). Per-IP DOCKER-USER limits skip Cloudflare ranges.
- **Turnstile** (bot check on register / login / password reset, 2026-11-28): widget "WaveHub" (Cloudflare
  dashboard → Turnstile; hostname `wavehubx.com`, Managed, no pre-clearance). Its two keys go in `.env` as
  `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` — `sh scripts/set-turnstile-keys.sh` asks for them (secret
  typed hidden), writes them and runs `docker compose up -d backend` (no frontend rebuild:
  the browser reads the site key from `/api/auth/turnstile`). Both empty = off. After switching it on or
  off, purge `/api/auth/turnstile` from Cloudflare's cache (Caching → Configuration → Custom Purge) or wait
  2 minutes. Code and rules: `backend/src/auth/CLAUDE.md`.
- Verified through Cloudflare: home/marketplace 200 over HTTP/2, `/api/health`, www→apex 301,
  http→https 308, both BOG callbacks reach the backend (200), SSE stream route (401 unauthenticated;
  25 s heartbeat < Cloudflare's 100 s idle timeout), uploads limit 27 MB < Cloudflare's 100 MB.
- **Origin lockdown** (superseded by the tunnel — no web port is published any more; kept for the
  rollback):
  `echo CF_ONLY=1 | sudo tee /etc/default/wavehub-firewall && sudo systemctl restart wavehub-firewall`
  — 80/443 then accept only Cloudflare, so nobody can bypass it via the IP. Undo: delete the file and
  restart the service. Re-check the Cloudflare ranges (cloudflare.com/ips) yearly in both
  `deploy/Caddyfile` and `deploy/host/web-connlimit.sh`.

### Cloudflare Tunnel (2026-11-28) — the server publishes no web ports
Why: the server's IP is public (`mail.wavehubx.com` A record + SPF — mail can't be proxied). With
80/443 open, even locked to Cloudflare's ranges, a flood at the IP still reached the server, and anyone
can point *their own* Cloudflare account at an origin to get around our zone's rules (a known 2024
bypass of IP-allowlisting Cloudflare). Now nothing listens for web traffic from the internet.
- `cloudflared` (compose service, image pinned, fixed IP `172.28.0.250`) keeps 4 outbound HTTP/2-over-TCP
  connections to Cloudflare (`protocol: http2` — QUIC/UDP 7844 timed out from this VPS) and hands every
  request to `caddy:80` (`deploy/cloudflared/config.yml`). Tunnel `wavehub`, id in `.env`
  `CLOUDFLARE_TUNNEL_ID`; DNS `@` and `www` are proxied CNAMEs → `<id>.cfargotunnel.com`.
- Credentials: `/opt/wavehub/.cloudflared/credentials.json` only (mode 0400, uid 65532 = the image's
  nonroot user; git- and docker-ignored). The account certificate `cert.pem` used to create the tunnel
  and its DNS routes was deleted afterwards — to add a route again: `cloudflared tunnel login` (writes a
  new `cert.pem` into that folder after you approve the link in the Cloudflare dashboard), then
  `docker run --rm -v /opt/wavehub/.cloudflared:/home/nonroot/.cloudflared cloudflare/cloudflared:<ver>
  tunnel route dns --overwrite-dns <id> <hostname>`, then delete `cert.pem` again.
- Caddy: `auto_https off`, sites `http://{$DOMAIN}` / `http://www.{$DOMAIN}`, no `ports:`. Visitor IP:
  `trusted_proxies 172.28.0.250/32` + `CF-Connecting-IP`. A visitor who opened `http://` is redirected
  by Caddy (`X-Forwarded-Proto: http`), and Cloudflare "Always Use HTTPS" is on too.
- Host: ufw no longer allows 80/443; `wavehub-firewall.service` (DOCKER-USER limits for published 80/443)
  is now a no-op but harmless. The Caddy rate limits, the edge cache and every Cloudflare rule still
  apply (they key on the hostname/visitor, not on how the origin is reached).
- Switch-over was done without downtime: Caddy served both HTTPS (direct) and HTTP (tunnel), the tunnel
  was proved on a throwaway hostname, `route dns --overwrite-dns` replaced the A records in place, and the
  DOCKER-USER counter showed zero new direct connections before the ports were closed.
- **Rollback** (tunnel broken and not fixable quickly): in Cloudflare DNS replace the `@` and `www`
  CNAMEs with proxied A records → the server IP; in `deploy/Caddyfile` remove `auto_https off`, put the
  `{$DOMAIN}` / `www.{$DOMAIN}` HTTPS addresses back next to the `http://` ones and add Cloudflare's
  ranges back to `trusted_proxies`; give the `caddy` service `ports: ["0.0.0.0:80:80", "0.0.0.0:443:443"]`;
  `sudo ufw allow proto tcp from 0.0.0.0/0 to any port 80,443`; `docker compose up -d caddy` (the old
  Let's Encrypt certificate is still in the `caddy_data` volume and renews itself).
- Health: `docker compose logs cloudflared | grep "Registered tunnel connection"` (4 lines on start);
  Cloudflare dashboard → Zero Trust → Networks → Tunnels shows `wavehub` *Healthy*. If it's down, the site shows
  Cloudflare error 1033 — `docker compose up -d cloudflared`.

### ClamAV upload scanning (2026-11-28)
- Compose service `clamav` (`clamav/clamav`, pinned; private network only, 3 GB memory cap; signatures
  in the `clamav_db` volume, refreshed by freshclam every 2 h). The backend streams every upload to it
  (`CLAMAV_HOST`, default `clamav`) — rules in `backend/src/storage/CLAUDE.md`: infected → refused (422),
  scanner down → PDF/ZIP refused (503), photos/videos allowed.
- First start: ~300 MB download, a few minutes until `docker compose ps clamav` says *healthy*.
- Check it: `docker compose exec clamav clamdscan --version` (shows the signature date);
  `docker compose logs --tail 20 clamav` (freshclam updates, any `FOUND`). A refused upload is logged
  by the backend as `Upload refused, malware signature "…"`.
- Switch off (low-memory server): `CLAMAV_HOST=` in `.env`, `docker compose up -d backend`, then
  `docker compose stop clamav`.

### HTTP flood, 2026-11-28 (Cloudflare 522)
A botnet (mostly ID/BR/IN/BD/US/MX, ~8 M requests on `/`, peaks ~1,500 req/s) looked like Chrome. Next.js
saturated, Caddy queued requests until its memory cap and was OOM-killed repeatedly — Cloudflare shows
**522** while Caddy restarts. Signs: `sudo dmesg -T | grep "Killed process"`, Caddy errors
`dial tcp ...:3000: i/o timeout`, Cloudflare Analytics → top path `/` in the millions.

Server side (done):
- **IPv6 bypass closed.** The web ports were also published on the VPS's IPv6 address, which the
  IPv4-only Cloudflare lockdown (`web-connlimit.sh`) doesn't cover, so part of the flood hit the origin
  directly (it shows in Caddy logs as `client_ip` `172.28.0.1`, docker-proxy's address). Compose now
  publishes `0.0.0.0:80/443` only, and ufw allows 80/443 for IPv4 only. Cloudflare reaches the origin
  over IPv4 (A record only) — **never add an AAAA record for `@`/`www`, and keep the ports IPv4-only.**
  (Since the tunnel no web port is published at all; this still applies to the rollback.)
- Caddyfile: `reverse_proxy frontend` fails fast (`dial_timeout 2s`, `lb_try_duration 5s`).
- Caddy `mem_limit` 768m → 1536m.
- **Request limits in Caddy** (custom image `deploy/caddy/Dockerfile` = Caddy 2.11.4 + `caddy-ratelimit`
  v0.1.0; zones in `deploy/Caddyfile`). Over a limit → instant `429` + `Retry-After`, nothing queued:
  per real visitor IP 60 pages / 10 s and 150 API calls / 10 s (uploads exempt); everyone together
  1,500 pages / 10 s and 4,000 API calls / 10 s. BOG callbacks are never limited. Verified: the 61st
  page request from one IP in 10 s got 429. A spread-out flood that passes Cloudflare can now only make
  some visitors see 429 for a few seconds — it can't exhaust memory or crash anything.
- Pages carry `Cache-Control: public, max-age=0, s-maxage=60` (Caddy fills it in when Next sends none),
  used by the Cloudflare cache rule below. After a frontend deploy the edge may serve the previous HTML
  for up to 60 s (Caching → Configuration → Purge Everything if that matters).

Cloudflare (Security → Security rules; free plan: 5 custom rules, 1 rate limit):
| Rule | Action | Normally |
|---|---|---|
| EMERGENCY flood: challenge pages — every path except `/api/*`, `/_next/static/*`, `/assets/*`, known bots | Managed Challenge | **off**; on during an attack (on since 2026-11-28 14:20) |
| Challenge pages outside Georgia — same paths, `ip.src.country ne "GE"` | Managed Challenge | off and **not used** — the owner wants every country treated the same (attack origin can't be known) |
| EMERGENCY API flood — `/api/*` except both BOG callbacks, `/api/health`, `/api/uploads/*` | Managed Challenge | off; only if `/api` itself is flooded (XHRs fail once a visitor's 30-min challenge pass expires) |
| Block scanners, exploit probes and scripted clients — `.php`, `/wp-`, `/.env`, `/.git`, `/.aws`, `phpmyadmin`, `/cgi-bin`, `/vendor/`, odd HTTP methods; empty/curl/python/Go/Java/okhttp/axios/HeadlessChrome UAs on non-`/api` paths | Block | on |
| Rate limit "Flood guard: pages + login" — `/api/auth/*` or any path outside `/api/*`, `/_next/*`, `/assets/*`; per IP >40 / 10 s | Block 10 s | on (replaced the `/api/auth/*`-only 20/10 s rule) |

Cache Rule (Caching → Cache Rules) **"Cache pages at the edge (flood shield)"**: `wavehubx.com` GET/HEAD
outside `/api/*` and `/_next/*` → eligible for cache, edge TTL from the origin header (60 s), 5xx never
stored, browsers don't cache, **query string ignored** (pages are identical whatever the query, so
`/?random` cache-busting doesn't reach the origin). The free plan's dashboard Edge TTL minimum is 2 h —
that's why the 60 s comes from the origin header instead. A bot that passes the challenge still gets
the cached page, and the per-IP rate limit still applies to it (challenge passage doesn't exempt it).

Cache Rule **"Cache public API data (flood shield)"** (2026-11-28, so page changes stay fast during an
attack): `wavehubx.com` GET/HEAD under `/api/` except `/api/uploads/*` → eligible for cache, edge TTL
from the origin header, **bypass when there is none**, **Browser TTL = Respect origin TTL** (without it
the zone's 4 h Browser Cache TTL rewrote `max-age=0` to `max-age=14400`, letting browsers keep a list
for 4 h — the frontend also fetches with `cache: 'no-cache'` since then),
**query string kept** (listing filters and pages differ by it). Only routes marked `@EdgeCache` in the
backend send `Cache-Control: public, max-age=0, s-maxage=15|60, stale-while-revalidate, stale-if-error=3600`
(`backend/src/common/edge-cache.ts`: listings browse, banners, `stats/*`, tournaments browse/leaderboard/
ranking, coaches browse, coaching packages, translations, content pages; categories/games/platform
timings+features at 60 s) — every other `/api` answer (anything per-user, errors) has no such header
and is never stored. So the public lists come from Cloudflare (~20-40 ms instead of 120-315 ms from the
origin, and no origin load), and if the server is down Cloudflare keeps serving the last good copy for
an hour. Staff edits of those things show up within ~30 s.

Never use "Under Attack" mode or Bot Fight Mode: both challenge BOG's server-to-server callbacks under
`/api/`, so top-ups/subscriptions would stop being credited. Cloudflare's network-layer, SSL/TLS and HTTP
DDoS managed rulesets are on by default (Security → DDoS protection); volumetric floods at the bare IP
are OVH's anti-DDoS. The origin IP stays public through `mail.wavehubx.com` / SPF (mail can't be proxied);
since the Cloudflare Tunnel no web port is open there at all, so that only matters for raw network floods.
