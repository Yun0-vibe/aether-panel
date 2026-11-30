#!/usr/bin/env bash
# One-time Codespace setup: deps + daemon build.
set -e

echo "==> installing panel deps"
npm install --prefix panel --no-audit --no-fund
npm install --prefix panel/client --no-audit --no-fund

echo "==> building daemon"
cd daemon && go mod download && go build -o bin/daemon . && cd ..

echo "==> starting the stack automatically (panel :3000, daemon :8080)"
nohup bash scripts/dev.sh > .devcontainer/aether-dev.log 2>&1 &

echo "==> done. Codespaces forwards 3000 (panel), 2022 (SFTP) and 25565 (Minecraft) for you."
echo "==> a default node and safe low-memory egg presets are created on first boot."
