# Security Policy

## Reporting a vulnerability

Do **not** open a public GitHub issue for security vulnerabilities.

Instead, use GitHub's private security advisory feature (Security ▸ Advisories ▸
Report a vulnerability) on this repository. Include a description, reproduction
steps and affected versions/commits. You will get a response within a few days;
coordinated disclosure is preferred and credit is happily given.

## Supported versions

Only the latest commit on `main` is supported. This project is in alpha — run it
on infrastructure you control and trust.

## Security model

### Trust boundaries

- **Panel** (Node/Fastify + SQLite): holds user accounts, sessions, node tokens
  (encrypted), the audit log. Exposes the web UI and the JSON API.
- **Daemon** (Go): runs on every game node **with root-level Docker access, by
  design** — it must be able to create containers. Only run it on machines/users
  you trust. Never expose the daemon port publicly; panel and daemon talk over a
  bearer-token HTTP API (`AETHER_TOKEN`).
- **Servers**: each server is an isolated Docker container with memory/CPU
  limits, `no-new-privileges`, and a bind-mounted data volume.

### Protections implemented

- Node daemon tokens are stored **encrypted at rest** (AES-256-GCM). The key is
  derived from `AETHER_SECRET` or an auto-generated secret in the settings table.
  Plaintext tokens are only ever returned once, at creation time.
- Daemon tokens are masked (`••••xxxx`) in every API response.
- Auth-sensitive routes (login, register, passkey, reauth, Discord OAuth) are
  rate-limited per IP with a fixed-window limiter.
- Sensitive account operations (password change, passkey management) require
  step-up reauth (passkey/TOTP) for accounts with a second factor.
- Sessions are httpOnly + SameSite=strict cookies; scrypt-hashed passwords.
- Every file-manager path is resolved server-side and jailed to the server's
  data directory; backup archives are screened against path traversal on restore.
- Egg/server env values are restricted to ASCII and validated JSON.
- The panel ships `noindex` and a restrictive robots.txt.
- An append-friendly **activity log** records logins and every sensitive
  mutation (power actions, file writes, backup restore/delete, subuser and
  allocation changes, admin CRUD) with user + IP, capped at 20k rows.

### Known limitations (alpha)

- The panel does not yet enforce HTTPS itself — put it behind a reverse proxy
  with TLS (Caddy, nginx, Cloudflare Tunnel).
- WebSocket console replay is truncated to the last 200 log lines.
- The activity log has no tamper protection; an attacker with DB write access
  can alter it.
- RCON passwords are read from server env and shipped per-request to the daemon;
  anyone with panel admin access can read server env.
