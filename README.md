# Aether Panel

<p align="center">
  <img src="panel/client/public/og.png" alt="Aether Panel banner" width="640" />
</p>

<h4 align="center">Servers, handled. An open-source, self-hosted Pterodactyl alternative — for games and everything else.</h4>

<p align="center">
  <a href="https://github.com/Yun0-vibe/aether-panel/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Yun0-vibe/aether-panel/ci.yml?branch=main&label=CI" /></a>
  <a href="LICENSE"><img alt="License MIT" src="https://img.shields.io/github/license/Yun0-vibe/aether-panel" /></a>
  <a href="https://github.com/Yun0-vibe/aether-panel/releases"><img alt="Release" src="https://img.shields.io/badge/status-alpha-orange" /></a>
</p>

A multi-tenant management panel in the spirit of Pterodactyl: deploy Minecraft, Valheim, Palworld — or nginx, PostgreSQL, Redis, Discord bots, any Docker app — into isolated containers on your own Linux nodes. Live console, file manager, backups, player management over RCON, per-server subusers, allocation pools and a full audit log, all through a clean web UI.

## Highlights

- **Nests & eggs** — presets grouped into nests (Minecraft, Game Servers, JavaScript, Python, Web, Databases, Apps & Tools). Eggs define the Docker image, ports, env defaults, an optional startup command and an optional RCON port. Import/export eggs as JSON. Optional install scripts create initial files (e.g. `eula.txt`) and startup detection picks `server.jar` / `index.js` / `main.py`.
- **Host anything** — every server is just a container: custom image + startup command + env, so the panel is as good at hosting a database as a Valheim world.
- **Allocations** — Pterodactyl-style ip:port pools per node. Bulk-create blocks, assign/free them from the admin tab or directly in the creation wizard.
- **Subusers** — share a server with other panel accounts using per-area permissions (console view/send, power, files, backups, players/RCON).
- **Players & RCON** — Minecraft server with RCON gets a Players tab: live roster, kick/ban, and a full RCON console. Generic RCON eggs work too.
- **Live stats** — per-server CPU/memory sparklines, node-level Docker stats (containers, cores, RAM) on the admin nodes page.
- **SFTP** — Wings-style file access on every node (port 2022): username is the server id, password is a short-lived scoped token generated in the Files tab (the node token still works as a legacy fallback), sessions are chrooted to that server's directory.
- **Backups & schedules** — one-off and scheduled tar.gz snapshots with retention, path-escape screened on restore.
- **Activity log** — who did what, to what, when: logins, power actions, file edits, backups, admin changes. Filterable in the admin portal.
- **Modern auth** — passwords, passkeys, TOTP (including passwordless TOTP sign-in), step-up reauth for sensitive actions, optional Discord OAuth.
- **Hardened by default** — node daemon tokens encrypted at rest (AES-256-GCM), rate-limited auth endpoints, `noindex`, sandboxed file manager.
- **2FA policy** — admins can require every account to enrol an authenticator or passkey; accounts without one keep only Profile → Security access until they do.
- **API keys** — per-user Bearer tokens (shown once, stored as hashes) for scripts and integrations.
- **Password reset** — self-service forgot/reset flow over any SMTP server, with one-hour single-use links.
- **Node transfers & clone** — stream a server's files between daemons (or duplicate it) with allocations reclaimed automatically.
- **Suspend & reinstall** — stop a server and block power-on, or re-run an egg's install script in a one-shot container.
- **First-boot install & startup detection** — on first start, the daemon runs the egg install script once (creating files like `eula.txt`), then auto-detects a startup command from uploaded files (`.jar`, `.js`, `.py`). You can also trigger detection from Files or Admin → Servers.
- **Disk quotas** — per-server limits enforced by the daemon, with live usage bars in the server console.
- **S3 backups** — copy snapshots to S3/R2/B2/MinIO and restore straight from the bucket.
- **Webhooks** — signed HMAC-SHA256 activity events to any HTTP endpoint, plus a 2–5 minute uptime heartbeat reporting panel status and node health (nodes can opt out).
- **Per-server databases** — generated MySQL/Redis credentials, optionally provisioned in a configured engine container.
- **Production hardening** — native panel TLS, daemon IP allowlists, live resource updates, panel DB backups with S3 off-site copy, and per-server Docker network modes.
- **Active/passive HA** — multiple panel instances share one database and elect a leader with an atomic lease; the standby takes over automatically.
- **Scoped credentials** — short-lived signed tokens for daemon API calls and per-server SFTP logins, so the all-powerful node token is never handed to users.

## Quick start with GitHub Codespaces (no local setup)

Your machine only needs GitHub — the panel, daemon, and Docker all run in the cloud:

1. On the repo page: **Code ▸ Codespaces ▸ Create codespace on main**.
2. Wait for setup — it installs deps, builds the daemon, **starts everything automatically**,
   and pre-registers the local node. No terminal commands needed.
3. Port **3000** auto-opens and forwards to your browser.
4. Register once → that account is **admin**.
5. Admin ▸ Servers → e.g. a Minecraft Java server. Egg defaults are capped at 1 vCPU / 1 GB
   in Codespaces so they fit smaller machines.
6. Start the server and watch the console. Ports **25565** (Minecraft) and **2022** (SFTP)
   are forwarded automatically; use the Codespaces URL/host for clients that need it.

Everything is automatic: node registration, port forwarding, scoped tokens and low-memory
presets. You can still change any of it later from the admin panel.

## One-command install (fresh codespace, VPS or box)

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Yun0-vibe/aether-panel/main/scripts/install.sh)"
```

Requires Node ≥ 20 + Go ≥ 1.25 (or Docker as a daemon fallback). The script clones, builds,
generates a random node token into `.env`, starts panel + daemon with `nohup` under `~/.aether`
and prints the exact next steps. Re-running is safe (idempotent).

## Pushing

```bash
git remote add origin https://github.com/Yun0-vibe/aether-panel.git
git push -u origin main
```

## Architecture

```
┌────────────────────┐        ┌──────────────────────┐
│  panel/ (TS)       │        │  daemon/ (Go)        │
│  Fastify + SQLite  │──HTTP──▶│  runs on each node   │
│  React + WS proxy  │        │  manages Docker      │
└────────────────────┘        └──────────────────────┘
         │
   ┌─────┴─────┐
   │   users   │  admin    ─ nodes, allocations, eggs, users, servers
   │  (browser)│  owner    ─ own servers + subuser sharing
   │           │  subuser  ─ per-server permission scopes
   └───────────┘
```

- **panel/** — Fastify API (Node), SQLite storage, React frontend with websocket console proxy.
- **daemon/** — Go agent running on every game node. Talks to the local Docker daemon, runs each
  server in its own container, streams stdin/stdout over websocket, executes RCON commands, and
  serves SFTP (plus optional TLS: certificate files or auto Let's Encrypt).

## Security notes

- The node daemon holds root-level Docker access **by design** — run it on a dedicated user/VPS
  you trust and never expose the daemon port publicly.
- **Node tokens are encrypted at rest** (AES-256-GCM). The key comes from `AETHER_SECRET`
  (or is auto-generated into the settings table on first boot). Tokens are shown once at
  creation and only as a masked hint afterwards; rotate them from the node's Edit dialog.
- **Auth endpoints are rate-limited** (login, registration, passkey and reauth routes) with a
  fixed-window limiter — no extra dependencies.
- **Activity log**: every sensitive mutation (logins, power actions, file writes, backup
  restore/delete, subuser and allocation changes, admin CRUD) is recorded with user, IP and
  detail, capped at 20k rows.
- **SFTP**: the daemon serves SFTP on port 2022 by default (same as Wings). Login is
  `<server id>` + a 24-hour scoped token issued by the panel's Files tab (or the node token
  as a legacy fallback); sessions are chrooted to that server's directory, cannot create
  links or change ownership, and hide daemon metadata. Failed logins are rate-limited per source
  address. Disable with `AETHER_SFTP_PORT=0`.
- **Scoped daemon tokens**: with `AETHER_SCOPED_TOKENS=true`, the panel signs short-lived
  HMAC tokens (read/write/files/backups/console/databases/transfer/sftp scopes) using
  `AETHER_SECRET`; the daemon verifies them locally. The static node token becomes a bootstrap
  credential only. Set `AETHER_NODE_ID` on each daemon to bind tokens to a node.
- **High availability**: `AETHER_HA_ENABLED=true` makes panel instances compete for an
  atomic SQLite leader lease. Only the leader listens and runs schedulers; a standby takes over
  within ~15 seconds. All instances must share the same `AETHER_DB_FILE` and `uploads/` volume.
  This is active/passive, not active/active multi-writer.
- **TLS**: set `AETHER_TLS_CERT` + `AETHER_TLS_KEY` to serve the node API over TLS, or
  `AETHER_ACME_DOMAIN` for auto Let's Encrypt (HTTP-01 challenge on port 80) — the same
  behaviour Wings offers. The panel itself supports TLS with `AETHER_PANEL_TLS_CERT` +
  `AETHER_PANEL_TLS_KEY` (and marks session cookies `Secure` when TLS is active).
- **Daemon network access**: `AETHER_ALLOWED_IPS` restricts the HTTP API, console WebSocket
  and SFTP to a comma-separated list of IPs/CIDRs. Leave unset only on trusted networks.
- **Panel database backups**: SQLite online backups can run automatically on a schedule,
  retained with a configurable cap and optionally copied to the S3 bucket under `system/aether-db/`.
- **Resource changes apply live**: memory/CPU edits use Docker's update API; image, env,
  ports, command or network changes recreate the container while preserving `/data`.
- **Disk quotas cover restores too**: local backup restores, node transfers, clones and
  S3 restores are measured before extraction and rejected if they exceed the quota.
- **Two-factor policy**: `require_2fa` blocks every page except account/auth routes for users without TOTP or a passkey; API keys bypass the gate (they are already a credential). The admin enabling the policy must have a second factor enrolled.
- **API keys**: only a SHA-256 hash is stored; plaintext is returned once. A password reset revokes all of a user's keys and sessions.
- **Password reset**: one-hour, single-use, hashed tokens sent over SMTP (implicit TLS or STARTTLS); reset requests never reveal whether an email exists.
- **S3 & webhooks**: bucket credentials, SMTP secrets and webhook secrets live in the panel settings table; webhook payloads are HMAC-signed and S3 uploads use AWS SigV4.
- **Heartbeat**: every 2–5 minutes the leader sends `panel.heartbeat` with panel uptime and per-node health; a final `offline` heartbeat is sent on graceful shutdown. Missing pings indicate an unclean outage. Hidden nodes are omitted from the payload.
- **Disk quotas**: the daemon counts a server's directory before file writes/uploads and refuses writes past the limit.
- The panel forbids public indexing (`noindex` + `robots.txt`). Sign-ups are **open by
  default**; admins can flip them off in Users ▸ registration switch, or force-close with
  `AETHER_OPEN_REGISTER=false`. The very first account always becomes admin.
- Every file operation is path-checked server-side; archives are screened against path escape
  on restore.

## Roadmap

- [x] Nodes, auth, console, power, files, backups, schedules, eggs
- [x] Nests & eggs for any Docker app (web/db/bot presets, import/export)
- [x] Allocations (ip:port pools per node)
- [x] Subusers with per-server permissions
- [x] Player management via RCON (Minecraft player list, kick/ban, RCON console)
- [x] Resource stats per server + node-level Docker stats
- [x] Activity/audit log + rate limiting + encrypted node tokens
- [x] SFTP-compatible file access (port 2022, per-server logins)
- [x] Two-factor enforced server-wide policy + user API keys
- [x] Password reset over SMTP + S3 backup targets + signed webhooks
- [x] Server transfer between nodes + clone, suspend/reinstall, disk quotas, per-server databases
- [x] First-boot install scripts + automatic startup detection (`.jar` / `.js` / `.py`)
- [x] Panel TLS, daemon IP allowlists, panel DB backups, live resource updates, Docker network modes
- [x] Active/passive HA, scoped daemon/SFTP tokens, per-database engine containers

## Releases

Pushing a tag `v*` triggers the release workflow, which cross-compiles static daemon
binaries (linux-amd64 + linux-arm64) and attaches them to a GitHub release with SHA-256
checksums:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

## Contributing

Issues and PRs welcome — the CI workflow builds `daemon` (Go), `panel` (Node/TS) and
`panel/client` (React) on every push, so make sure all three pass locally:

```bash
cd daemon && go build . && go vet ./... && go test ./...
cd panel && npm run build && npm test
cd panel/client && npm run build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for details. Security issues: please follow
[SECURITY.md](SECURITY.md) instead of opening a public issue.

## API contract

### Panel → Browser (`/api/*`)

Auth (cookie session):
- `POST /api/auth/register` `{email, password}` — open by default; first account becomes admin;
  admins can close it (Users tab) or force-close via `AETHER_OPEN_REGISTER=false`.
- `POST /api/auth/login` `{email, password, totp?, mfaToken?}` → sets `ae_session` httpOnly cookie
- `POST /api/auth/logout` · `GET /api/auth/me` (also returns `require2fa`, `mfaSetupRequired`)
- `POST /api/auth/forgot-password` `{email}` · `POST /api/auth/reset-password` `{token, password}` (SMTP)
- `POST /api/auth/passkey/options|login` · Discord OAuth under `/api/auth/discord*`
- `POST /api/account/reauth/*` — step-up verification (passkey / TOTP / password) → 10-min token
- `GET/POST /api/account/api-keys` `{name}` · `DELETE /api/account/api-keys/:kid` — Bearer key vault

User (owns or shares servers):
- `GET /api/servers?scope=mine|all` — own servers + servers shared with you (`via`, `permissions` per server)
- `GET /api/servers/:id` · `POST /api/servers/:id/power` `{action}` (needs `power` perm for subusers)
- `WS  /api/servers/:id/console` — view needs `console.view`, sending needs `console.send`
- `GET /api/servers/:id/stats` — live CPU/RAM relay (needs `console.view`)
- `GET /api/servers/:id/disk` — usage + quota (needs `files`)
- `GET /api/servers/:id/sftp` — scoped per-server SFTP username/password (24h, needs `files`)
- `POST /api/servers/:id/command` `{command}` — stdin line into the container (`console.send`)

Databases (perm `databases`):
- `GET/POST /api/servers/:id/databases` `{type: "mysql"|"redis", name, engineContainer?}` — generated credentials; `engineContainer` provisions that database in its own container
- `DELETE /api/servers/:id/databases/:dbid` — removes credentials and (if configured) the engine user

Files (perm `files`; ownership enforced, streamed through the panel):
- `GET /api/servers/:id/files?path=` · `GET .../files/read?path=` · `POST .../files/write`
- `POST .../files/upload?path=` · `GET .../files/tar?path=`
- `POST /api/servers/:id/files` `{action: "mkdir"|"delete"|"rename", path, to?}`

Backups (perm `backups`):
- `GET/POST /api/servers/:id/backups` · `GET .../backups/:bid` (download)
- `POST .../backups/:bid/restore` · `DELETE .../backups/:bid`
- S3: `GET /api/servers/:id/backups/s3` (list) · `POST .../s3/:bid` (upload)
  · `GET .../s3/:bid` (download) · `POST .../s3/:bid/restore` · `DELETE .../s3/:bid`

Subusers (owner/admin):
- `GET/POST /api/servers/:id/subusers` · `PATCH/DELETE /api/servers/:id/subusers/:uid`
- Permissions: `console.view`, `console.send`, `power`, `files`, `backups`, `rcon`, `databases`

Players / RCON (perm `rcon`; requires egg `rcon_port` + `RCON_PASSWORD` env):
- `GET /api/servers/:id/players` → `{raw, players[]}` (Minecraft `list` parsed)
- `POST /api/servers/:id/rcon` `{command}` → `{response}`

Activity:
- `GET /api/activity` — own entries · `GET /api/admin/activity` — everything (filter by `action`, `userId`, paginated)

Admin only:
- `GET/POST/PATCH/DELETE /api/admin/users(/:id)` — users & roles
- `GET/POST/PATCH/DELETE /api/admin/nodes(/:id)` — nodes; tokens encrypted at rest, shown once at creation
- `GET /api/admin/nodes/status` — reachability + token hint · `GET /api/admin/nodes/:id/stats` — Docker host stats
- `GET/POST /api/admin/allocations` `{nodeId, ip, alias, protocol, portStart, portEnd}` (≤512 per block)
- `PATCH/DELETE /api/admin/allocations/:aid` · `POST .../assign {serverId}` · `POST .../unassign`
- `GET/POST/PATCH/DELETE /api/admin/eggs(/:id)` — presets (incl. `startup`, `rconPort`)
- `GET/POST/PATCH/DELETE /api/admin/nests(/:id)` — nest grouping
- `GET/POST/PATCH/DELETE /api/admin/servers(/:id)` — server provisioning (accepts `eggId`, `allocationId`, `env`, `diskLimitMB`)
- `POST /api/admin/servers/:id/transfer` `{nodeId, allocationId?}` · `POST .../clone` `{name, nodeId?, allocationId?}`
- `POST /api/admin/servers/:id/suspend` `{suspended}` · `POST .../reinstall` — one-shot install container
- `POST /api/admin/servers/:id/detect` — run egg startup detection (also available as `POST /api/servers/:id/detect`)
- `GET/PATCH /api/admin/registration` · `GET/PATCH /api/admin/branding` · `GET/PATCH /api/admin/discord`
- `GET/PATCH /api/admin/security` — `require2fa` policy · `GET/PATCH /api/admin/smtp` + `POST /api/admin/smtp/test`
- `GET/PATCH /api/admin/s3` + `POST /api/admin/s3/test` — off-site backups
- `GET/PATCH /api/admin/webhooks` + `POST /api/admin/webhooks/test` — signed event delivery and heartbeat settings (`heartbeatEnabled`, `heartbeatMinutes` 2–5); `POST /api/admin/webhooks/heartbeat` sends one now
- Node create/patch accepts `heartbeatEnabled: false` to hide that node from heartbeat payloads
- `GET/PATCH /api/admin/database-backup` + `POST /api/admin/database-backup/run` — SQLite snapshots

### Panel ↔ Daemon (`http://node:8080/v1/*`, `Authorization: Bearer <token>`)

- `POST   /v1/servers` `{id, name, image, env{}, ports[], hostPort, memoryMB, cpus, command, owner, suspended, diskLimitMB, installImage, installScript, startupDetect, networkMode}`
- `POST   /v1/servers/:id/power` `{action: "start"|"stop"|"restart"|"kill"}` (blocked when suspended)
- `POST   /v1/servers/:id/suspend` `{suspended}` · `POST .../reinstall` — egg install script (one-shot container)
- `POST   /v1/servers/:id/detect` — run `startupDetect` and store the detected `command`; first power-on runs install/detect automatically
- `GET    /v1/servers/:id/disk` → `{bytes, files, limitMB}`
- `GET    /v1/servers/:id/export` → tar.gz stream · `POST .../import` ← tar.gz stream (transfer/clone/S3 restore)
- `POST   /v1/servers/:id/databases` `{type, name, username, password, action}` — engine provisioning
- `POST   /v1/servers/:id/command` `{command}` — stdin line
- `POST   /v1/servers/:id/rcon` `{host, port, password, command}` — Source RCON exec
- `DELETE /v1/servers/:id`
- `GET    /v1/servers/:id` · `GET /v1/servers/:id/stats` · `GET /v1/node/stats`
- `GET    /v1/ws/:id` → websocket; frames: `{"t":"out","d":"..."}` stdout, `{"t":"in","d":"cmd"}` stdin
- `GET/POST /v1/files/:id(/read|write|upload|tar|mkdir|delete|rename)` → container-file management
- `GET/POST /v1/backups/:id(/:bid|/:bid/restore)` → backups

### Node daemon extras

Optional environment switches, per node:

- `AETHER_SFTP_PORT` — SFTP listener (default `2022`, same as Wings; `0` disables).
  Connect with user = `<server id>`, password = the scoped token from the server's Files tab
  (or the node token as a legacy fallback); the session is rooted at that
  server's directory and shares the panel's path guards.
- `AETHER_TLS_CERT` + `AETHER_TLS_KEY` — serve the node API over TLS from certificate files.
- `AETHER_ACME_DOMAIN` — comma-separated hostnames for automatic Let's Encrypt TLS
  (HTTP-01 challenge on port 80; certificates cache under the config dir or in
  `AETHER_ACME_CACHE_DIR`).
- `AETHER_DB_MYSQL_CONTAINER` + `AETHER_DB_MYSQL_ROOT_PASSWORD` — container used to
  provision MySQL/MariaDB databases created in the panel (optional; without it the panel still
  stores the generated credentials).
- `AETHER_DB_REDIS_CONTAINER` (+ optional `AETHER_DB_REDIS_PASSWORD`) — same for Redis ACL users.
- `AETHER_ALLOWED_IPS` — comma-separated IPs/CIDRs permitted to reach the daemon API,
  console WebSocket and SFTP. Use this to restrict the node to your panel's address.
- `AETHER_SECRET` — must match the panel's app secret so the daemon can verify scoped tokens.
  Optionally override the verification key with `AETHER_SCOPED_SECRET`.
- `AETHER_NODE_ID` — optional node identity claimed by scoped tokens; mismatched tokens are rejected.

### Panel environment

- `AETHER_SCOPED_TOKENS=true` — send short-lived scoped tokens instead of the node token to daemons.
- `AETHER_HA_ENABLED=true` — enable the leader lease; `AETHER_HA_INSTANCE` names this instance.
  Share `AETHER_DB_FILE` and `uploads/` between all instances (NFS/EFS or a replicated volume).
- `AETHER_PANEL_TLS_CERT` + `AETHER_PANEL_TLS_KEY` — serve the panel itself over HTTPS.
- `AETHER_SECRET` — app secret used for encrypted tokens and scoped-token signatures; must be
  identical across panel instances and daemons when scoped tokens are enabled.

## Clean rebuild (no containers, pure native toolchain)

Everything compiles natively — Node for the panel, Go for the daemon binary. No Docker is ever
required unless you want to *run game containers* on a node.

```bash
bash scripts/rebuild.sh            # clean install + build all three components
bash scripts/rebuild.sh --start    # build + launch panel (:3000) and daemon (:8080)
```

Windows equivalent:

```powershell
powershell -File scripts\rebuild.ps1
powershell -File scripts\rebuild.ps1 -Start
```

## Development

```bash
# panel (api on :3000, client dev server on :5173)
cd panel && npm install && npm install --prefix client && npm run dev

# daemon (compiles everywhere; containers only run where Docker exists)
cd daemon && go build -o bin/daemon .
```

## Deploying a Linux node

1. Install Docker: `curl -fsSL https://get.docker.com | sh`
2. Create an admin user (first panel registration) and add a **node** in Admin → Nodes.
   Leave the token blank and the panel generates one — copy it from the reveal dialog
   (or set `AETHER_SECRET` first if you want the key pinned to your environment).
3. On the node:
   ```bash
   cd daemon
   docker build -t aether-daemon .
   docker run -d --name aether-daemon --restart unless-stopped \
     --pid host -p 8080:8080 -p 2022:2022 \
     -e AETHER_TOKEN=<token-from-panel> \
     -v /var/run/docker.sock:/var/run/docker.sock \
     -v daemon-config:/var/lib/aether/config \
     aether-daemon
   ```
   Or run the binary directly with the bundled `daemon.service` systemd unit
   (`AETHER_TOKEN=<token>`, `AETHER_CONFIG_DIR=/var/lib/aether/config`), or grab a
   prebuilt binary from the [Releases](https://github.com/Yun0-vibe/aether-panel/releases) page.
4. The node goes online automatically — create **allocations** (optional), pick an **egg**
   and create **servers** assigned to users.

## Bootstrapping

Open the panel while the database has zero users → the first registration becomes `admin`.
Then create a **node** in Admin, store its token, run the daemon on the Linux node with
`AETHER_TOKEN=<token> AETHER_PORT=8080 ./daemon`. Then create **servers** assigned to users.
