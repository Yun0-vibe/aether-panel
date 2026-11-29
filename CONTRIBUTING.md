# Contributing to Aether Panel

Thanks for helping build a better open-source panel! This guide covers the
basics; the [README](README.md) covers architecture and the API contract.

## Development setup

Requirements: Node ≥ 20, Go ≥ 1.25, npm.

```bash
git clone https://github.com/Yun0-vibe/aether-panel.git
cd aether-panel

# API + database (sqlite) — terminal 1
cd panel && npm install && npm install --prefix client && npm run dev

# React client dev server — terminal 2 (vite on :5173, proxies to :3000)
cd panel/client && npm run dev

# Go daemon — terminal 3
cd daemon && go build -o bin/daemon . && AETHER_TOKEN=dev bin/daemon
```

`bash scripts/rebuild.sh --start` does a clean build of all three components and
launches the panel + daemon in one go.

## Before you open a PR

CI builds all three components on every push and PR — make sure all pass locally:

```bash
cd daemon && go build . && go vet ./...
cd panel && npm run build
cd panel/client && npm run build
```

Keep PRs focused: one feature or fix per PR, with a short description of what
changed and why. Screenshots/GIFs are appreciated for UI changes.

## Code style

- TypeScript: the existing strictness settings are the contract; avoid `any` in
  new code where a real type will do.
- Go: run `gofmt` (tabs, standard layout) and keep handlers thin — heavy lifting
  belongs in `docker.go` / `hub.go` / `rcon.go` style helpers.
- CSS: Tailwind utility classes inline; global additions go in `styles.css`.
- Icons come from `lucide-react` via the `Icon*` exports in `components/Icons.tsx`.

## Adding an egg preset

Eggs are seeded in `panel/src/db.ts` (`EGG_SEED` + `NEST_SEED`). A good egg:

1. Uses a well-maintained Docker image with sane defaults.
2. Declares the exact tcp/udp ports it binds on the host.
3. Documents every env var in the description (and ships safe defaults).
4. Sets `startup` when the image needs an explicit command (e.g. `node "$STARTUP_FILE"`).
5. Sets `rcon_port` only if the image speaks Source RCON and documents the password env.

Open the admin portal (Eggs & nests ▸ Import JSON) to test your JSON before
submitting it as a seed change.

## Reporting bugs & security issues

- Bugs: open a GitHub issue with the bug_report template — include logs, the
  commit, and reproduction steps.
- Security: follow [SECURITY.md](SECURITY.md) — please no public issues for
  vulnerabilities.
