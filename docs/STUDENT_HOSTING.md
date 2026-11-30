# Free / no-card hosting guide for Aether Panel (students)

Last verified: December 2026.

## What actually works without a credit card

| Provider | Free offer | Card needed? | Good for Aether? |
| --- | --- | --- | --- |
| **AWS Free Plan** | $100 signup credit + up to $100 more from activities, 6 months, no charges while on Free Plan | Often **no** with the new GitHub/Google/Apple sign-in flow | **Yes** — EC2 VM with Docker |
| Oracle Always Free | 2 OCPU / 12 GB ARM VM forever | **Yes**, card for identity verification | Great, but not card-free |
| Google Cloud | $300 trial / 90 days | **Yes** | Possible, but not card-free |
| Azure for Students | $100 credit, no card | No | You said it won't work for you |
| GitHub Student Pack | Azure credit + Heroku ($13/mo, needs card) + MongoDB Atlas $50 | Mostly | No VM without Azure/Heroku card |

**Recommendation: AWS Free Plan.** If the AWS signup page asks for a card, stop — there is no card-free VM path left for you.

---

## 1. Create the AWS account (no card)

1. Go to <https://aws.amazon.com/free>.
2. Choose **Create a free account**. When offered, sign in with **GitHub** / **Google** / **Apple** — the new account flow can skip the card field in many regions.
3. Select the **Free plan** (not Paid plan). On the Free plan you are not charged; it ends after 6 months or when the credits run out.
4. Set your region to the one closest to you.
5. **Immediately** open **Billing ▸ Budgets ▸ Create budget**, set `$1`, and add your email. This is a safety net.

> If the signup form demands a card, close the tab. Do not use someone else's card without their permission.

---

## 2. Launch a small VM

1. Console ▸ **EC2 ▸ Instances ▸ Launch instances**.
2. AMI: **Ubuntu 24.04 LTS**.
3. Type: `t3.micro` or `t2.micro` (x86) — small but enough for the panel + daemon + 1 light server. If you pick ARM (`t4g`), use the ARM64 Ubuntu AMI.
4. Storage: 30 GB.
5. Create a **key pair** and save the `.pem` file.
6. Security group inbound rules:
   - SSH `22` — **My IP only**
   - Panel `3000` — My IP (or `0.0.0.0/0` if you use a tunnel instead)
   - Daemon `8080` — **My IP only** (never open this publicly)
   - SFTP `2022` — My IP
   - Your game ports, e.g. Minecraft `25565` TCP
7. Launch and note the **public IPv4 address**.

---

## 3. Install dependencies on the VM

SSH in:

```bash
ssh -i ~/path/to/key.pem ubuntu@YOUR_PUBLIC_IP
```

Then:

```bash
sudo apt update
sudo apt install -y git curl build-essential docker.io ufw

# Docker on boot
sudo systemctl enable --now docker
sudo usermod -aG docker ubuntu
newgrp docker    # or log out and back in

# Node 24 (Aether needs >= 20)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs

# Go 1.25
curl -fsSLO https://go.dev/dl/go1.25.0.linux-amd64.tar.gz
sudo rm -rf /usr/local/go
sudo tar -C /usr/local -xzf go1.25.0.linux-amd64.tar.gz
echo 'export PATH=$PATH:/usr/local/go/bin' >> ~/.bashrc
source ~/.bashrc
```

Verify: `node -v`, `go version`, `docker ps`.

---

## 4. Install Aether Panel

```bash
git clone https://github.com/Yun0-vibe/aether-panel.git
cd aether-panel
bash scripts/install.sh
```

The script builds all three components, generates a node token and starts the panel + daemon under `nohup`. Read the output — it prints the token and next steps.

Set these in `~/.aether/.env` (or your shell) **before** starting, so scoped tokens work:

```bash
AETHER_SECRET=replace-with-a-long-random-string
AETHER_SCOPED_TOKENS=true
```

Restart the stack after changing env vars.

---

## 5. First-time setup

1. Open `http://YOUR_PUBLIC_IP:3000` (or use a Cloudflare Tunnel — see below).
2. Register the first account → it becomes **admin**.
3. Admin ▸ Nodes → add a node:
   - `host: 127.0.0.1`
   - `daemonPort: 8080`
   - token: the one printed by `scripts/install.sh`
4. Admin ▸ Servers → create a server from an egg, then Start it.

---

## 6. Optional: avoid opening ports with Cloudflare Tunnel

If you don't want to expose ports directly:

```bash
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o cloudflared
chmod +x cloudflared
./cloudflared tunnel --url http://localhost:3000
```

That gives you a public HTTPS URL for the panel. Use **playit.gg** for game-server TCP/UDP ports.

---

## 7. Monitoring and staying free

- Admin ▸ Settings ▸ Webhooks → enable the **2–5 minute heartbeat** so you know if the panel or a node goes offline.
- Admin ▸ Settings ▸ Panel database backups → enable automatic SQLite backups (optionally to S3).
- Keep **only one** small EC2 instance running; delete unused volumes/IPs.
- Set a `$1` AWS budget alert.
- The Free plan lasts 6 months. When it ends, the instance stops being free — terminate it or be ready to switch to a paid plan (which needs a card).

---

## Why the other routes are out

- **Oracle**: excellent free ARM VM, but the FAQ explicitly requires a credit/debit card for identity verification.
- **GCP**: $300 trial requires a payment method. Student "Skills credits" are for labs, not hosting.
- **Azure**: you ruled it out.
- **GitHub Student Pack**: the DigitalOcean credit ended in 2026; remaining cloud offers either require a card or aren't VMs.
