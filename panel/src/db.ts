import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decrypt, deriveKey, encrypt, tokenHint } from "./secretbox.js";

export const dbFile =
  process.env.AETHER_DB_FILE ?? path.join(process.cwd(), "data.db");
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

export const db = new Database(dbFile);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  host TEXT NOT NULL,
  daemon_port INTEGER NOT NULL DEFAULT 8080,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  image TEXT NOT NULL,
  env TEXT NOT NULL DEFAULT '{}',
  port INTEGER,
  memory_mb INTEGER,
  cpus REAL,
  command TEXT,
  created_at INTEGER NOT NULL,
  backup_every_hours INTEGER NOT NULL DEFAULT 0,
  last_backup_at INTEGER
);
CREATE TABLE IF NOT EXISTS eggs (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL,
  ports TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  memory_mb INTEGER NOT NULL DEFAULT 2048,
  cpus REAL NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 100
);
CREATE TABLE IF NOT EXISTS nests (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  sort INTEGER NOT NULL DEFAULT 100
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT UNIQUE NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  device_type TEXT NOT NULL DEFAULT 'singleDevice',
  backed_up INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS allocations (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  port INTEGER NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'tcp',
  alias TEXT NOT NULL DEFAULT '',
  server_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alloc_node_port ON allocations(node_id, port, protocol);
CREATE TABLE IF NOT EXISTS server_subusers (
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permissions TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  invited_by TEXT,
  PRIMARY KEY (server_id, user_id)
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  user_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity(created_at);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS server_databases (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'mysql',
  name TEXT NOT NULL,
  username TEXT NOT NULL,
  password_enc TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_server_databases_server ON server_databases(server_id);
`);

// Per-database engine override: lets each server use its own MySQL/Redis
// container instead of one node-wide engine.
try {
  db.exec("ALTER TABLE server_databases ADD COLUMN engine_container TEXT NOT NULL DEFAULT ''");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE server_databases ADD COLUMN engine_host TEXT NOT NULL DEFAULT ''");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE server_databases ADD COLUMN engine_port INTEGER NOT NULL DEFAULT 0");
} catch { /* column exists */ }

// HA leader lease: a single atomic row picks the active panel instance.
db.exec(`
CREATE TABLE IF NOT EXISTS ha_leader (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  instance_id TEXT NOT NULL,
  last_seen INTEGER NOT NULL
);
`);

// Existing databases may predate the 2FA / Discord-oauth columns.
try {
  db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE users ADD COLUMN discord_username TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE users ADD COLUMN discord_avatar TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE users ADD COLUMN avatar_url TEXT");
} catch { /* column exists */ }

// Uploads directory for branding images and avatars (files, not DB blobs).
export const uploadsDir = path.join(process.cwd(), "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

export interface Egg {
  id: string;
  name: string;
  description: string;
  image: string;
  ports: string;
  env: string;
  memory_mb: number;
  cpus: number;
  sort: number;
  nest_id?: string;
  /** Optional shell command overriding the image entrypoint, e.g. `node "$STARTUP_FILE"`. */
  startup?: string | null;
  /** Host-mapped RCON port; when set the server view offers a Players tab. */
  rcon_port?: number | null;
  /** Optional one-shot install container image used by "Reinstall". */
  install_image?: string | null;
  /** Shell command executed inside install_image with /data mounted. */
  install_script?: string | null;
  /** Shell snippet that prints the detected startup command, Pterodactyl-style. */
  startup_detect?: string | null;
  /** Docker network mode: "" / "bridge", "host", or a custom network name. */
  network_mode?: string | null;
}

export interface Nest {
  id: string;
  name: string;
  sort: number;
}

// Game presets ("eggs") — inserted once, updated on boot if the seed changed.
const EGG_SEED: Egg[] = [
  {
    id: "minecraft-java",
    name: "Minecraft Java",
    description: "Vanilla/Paper/Fabric via itzg/minecraft-server. Set TYPE=PAPER or TYPE=FABRIC in env. RCON enabled — Players tab works out of the box.",
    image: "itzg/minecraft-server",
    ports: JSON.stringify([
      { port: 25565, protocol: "tcp" },
      { port: 25575, protocol: "tcp" },
    ]),
    env: JSON.stringify({ EULA: "TRUE", TYPE: "VANILLA", VERSION: "LATEST", MEMORY: "1G", MOTD: "Aether Panel", ENABLE_RCON: "TRUE", RCON_PORT: "25575", RCON_PASSWORD: "ChangeMe-Rcon-1" }),
    memory_mb: 2048,
    cpus: 1,
    sort: 10,
    rcon_port: 25575,
    install_image: "alpine:3.20",
    install_script: 'cd /data && if [ ! -f eula.txt ]; then echo "eula=true" > eula.txt; fi',
    startup_detect: 'if [ -f server.jar ]; then echo "java -Xms128M -Xmx$MEMORY -jar server.jar nogui"; elif [ -f paper.jar ]; then echo "java -Xms128M -Xmx$MEMORY -jar paper.jar nogui"; elif [ -f fabric-server-launch.jar ]; then echo "java -Xms128M -Xmx$MEMORY -jar fabric-server-launch.jar nogui"; elif [ -f forge.jar ]; then echo "java -Xms128M -Xmx$MEMORY -jar forge.jar nogui"; fi',
  },
  {
    id: "minecraft-bedrock",
    name: "Minecraft Bedrock",
    description: "Cross-platform Bedrock server (UDP 19132).",
    image: "itzg/minecraft-bedrock-server",
    ports: JSON.stringify([
      { port: 19132, protocol: "udp" },
      { port: 19132, protocol: "tcp" },
    ]),
    env: JSON.stringify({ EULA: "TRUE", SERVER_NAME: "Aether Bedrock" }),
    memory_mb: 2048,
    cpus: 1,
    sort: 11,
  },
  {
    id: "valheim",
    name: "Valheim",
    description: "Valheim dedicated (UDP 2456-2458). Set PASSWORD in env (min 5 chars).",
    image: "itzg/valheim-server",
    ports: JSON.stringify([
      { port: 2456, protocol: "udp" },
      { port: 2457, protocol: "udp" },
      { port: 2458, protocol: "udp" },
    ]),
    env: JSON.stringify({
      SERVER_NAME: "Aether Server",
      WORLD_NAME: "Midgard",
      SERVER_PUBLIC: "0",
      SERVER_PORT: "2456",
    }),
    memory_mb: 4096,
    cpus: 2,
    sort: 20,
  },
  {
    id: "palworld",
    name: "Palworld",
    description: "Palworld dedicated (UDP 8211). Heavy: needs 4GB+ RAM.",
    image: "thijsvanloef/palworld-server-docker",
    ports: JSON.stringify([
      { port: 8211, protocol: "udp" },
      { port: 27015, protocol: "udp" },
    ]),
    env: JSON.stringify({
      PORT: "8211",
      PLAYERS: "16",
      COMMUNITY: "false",
      SERVER_NAME: "Aether Palworld",
    }),
    memory_mb: 6144,
    cpus: 2,
    sort: 30,
  },
  {
    id: "cs2",
    name: "Counter-Strike 2",
    description: "CS2 dedicated server. Requires a GSLT match token for public play.",
    image: "cm2network/cs2",
    ports: JSON.stringify([
      { port: 27015, protocol: "tcp" },
      { port: 27015, protocol: "udp" },
    ]),
    env: JSON.stringify({}),
    memory_mb: 4096,
    cpus: 2,
    sort: 40,
  },
  {
    id: "terraria",
    name: "Terraria",
    description: "Terraria dedicated server (tshock).",
    image: "quantumforce/terraria-server",
    ports: JSON.stringify([{ port: 7777, protocol: "tcp" }]),
    env: JSON.stringify({}),
    memory_mb: 2048,
    cpus: 1,
    sort: 50,
  },
  {
    id: "discord-js",
    name: "Discord Bot (Node.js)",
    description: "discord.js bot on Node 20. Upload your code into /data, set STARTUP_FILE (e.g. index.js) and DISCORD_TOKEN in env.",
    image: "node:20-bookworm-slim",
    ports: JSON.stringify([]),
    env: JSON.stringify({ STARTUP_FILE: "index.js", DISCORD_TOKEN: "" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 110,
    startup: 'node "$STARTUP_FILE"',
    install_image: "node:20-bookworm-slim",
    install_script: 'cd /data && if [ -f package.json ]; then npm install --omit=dev; fi',
    startup_detect: 'if [ -f package.json ] && grep -q \'"type"[[:space:]]*:[[:space:]]*"module"\' package.json; then echo "node index.js"; elif [ -f index.js ]; then echo "node index.js"; elif [ -f main.js ]; then echo "node main.js"; elif [ -f bot.js ]; then echo "node bot.js"; elif [ -f app.js ]; then echo "node app.js"; elif [ -f server.js ]; then echo "node server.js"; fi',
  },
  {
    id: "nodejs-app",
    name: "Node.js App",
    description: "Generic Node 20 app. Set STARTUP_FILE; add PORT if it listens on HTTP (3000 pre-mapped). Working directory is /data.",
    image: "node:20-bookworm-slim",
    ports: JSON.stringify([{ port: 3000, protocol: "tcp" }]),
    env: JSON.stringify({ STARTUP_FILE: "index.js", PORT: "3000" }),
    memory_mb: 1024,
    cpus: 1,
    sort: 111,
    startup: 'cd /data && node "$STARTUP_FILE"',
    install_image: "node:20-bookworm-slim",
    install_script: 'cd /data && if [ -f package.json ]; then npm install --omit=dev; fi',
    startup_detect: 'if [ -f index.js ]; then echo "node index.js"; elif [ -f main.js ]; then echo "node main.js"; elif [ -f bot.js ]; then echo "node bot.js"; elif [ -f app.js ]; then echo "node app.js"; elif [ -f server.js ]; then echo "node server.js"; elif [ -f package.json ]; then echo "npm start"; fi',
  },
  {
    id: "discord-py",
    name: "Discord Bot (Python)",
    description: "discord.py bot on Python 3.12. Upload your code into /data, set STARTUP_FILE (e.g. main.py) and DISCORD_TOKEN in env.",
    image: "python:3.12-slim",
    ports: JSON.stringify([]),
    env: JSON.stringify({ STARTUP_FILE: "main.py", DISCORD_TOKEN: "" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 120,
    startup: 'python "$STARTUP_FILE"',
    install_image: "python:3.12-slim",
    install_script: 'cd /data && if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi',
    startup_detect: 'if [ -f main.py ]; then echo "python main.py"; elif [ -f bot.py ]; then echo "python bot.py"; elif [ -f app.py ]; then echo "python app.py"; elif [ -f run.py ]; then echo "python run.py"; elif [ -f server.py ]; then echo "python server.py"; fi',
  },
  {
    id: "python-app",
    name: "Python App",
    description: "Generic Python 3.12 app. Set STARTUP_FILE; add PORT if it listens on HTTP (8080 pre-mapped). Working directory is /data.",
    image: "python:3.12-slim",
    ports: JSON.stringify([{ port: 8080, protocol: "tcp" }]),
    env: JSON.stringify({ STARTUP_FILE: "main.py", PORT: "8080" }),
    memory_mb: 1024,
    cpus: 1,
    sort: 121,
    startup: 'cd /data && python "$STARTUP_FILE"',
    install_image: "python:3.12-slim",
    install_script: 'cd /data && if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi',
    startup_detect: 'if [ -f main.py ]; then echo "python main.py"; elif [ -f bot.py ]; then echo "python bot.py"; elif [ -f app.py ]; then echo "python app.py"; elif [ -f run.py ]; then echo "python run.py"; elif [ -f server.py ]; then echo "python server.py"; fi',
  },
  {
    id: "nginx-web",
    name: "Static Website (nginx)",
    description: "Serve a static site from /data. Upload your HTML into the html/ folder — nginx.conf ships with the image defaults.",
    image: "nginx:alpine",
    ports: JSON.stringify([{ port: 80, protocol: "tcp" }]),
    env: JSON.stringify({}),
    memory_mb: 256,
    cpus: 0.5,
    sort: 131,
    startup: 'cp -r /data/html/* /usr/share/nginx/html/ 2>/dev/null || true; exec nginx -g "daemon off;"',
  },
  {
    id: "caddy-web",
    name: "Caddy Web Server",
    description: "Caddy 2 with automatic HTTPS. Put your Caddyfile and site in /data.",
    image: "caddy:alpine",
    ports: JSON.stringify([
      { port: 80, protocol: "tcp" },
      { port: 443, protocol: "tcp" },
      { port: 443, protocol: "udp" },
    ]),
    env: JSON.stringify({}),
    memory_mb: 256,
    cpus: 0.5,
    sort: 132,
    startup: 'caddy run --config /data/Caddyfile --adapter caddyfile',
  },
  {
    id: "postgres-db",
    name: "PostgreSQL 16",
    description: "Postgres with data persisted in /data. Set POSTGRES_PASSWORD in env (required), optionally POSTGRES_USER/DB.",
    image: "postgres:16-alpine",
    ports: JSON.stringify([{ port: 5432, protocol: "tcp" }]),
    env: JSON.stringify({ POSTGRES_PASSWORD: "ChangeMe-Pg-1", PGDATA: "/data/pg" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 141,
  },
  {
    id: "redis-db",
    name: "Redis 7",
    description: "In-memory cache with AOF persistence in /data. Set REDIS_PASSWORD in env and it is required on connect.",
    image: "redis:7-alpine",
    ports: JSON.stringify([{ port: 6379, protocol: "tcp" }]),
    env: JSON.stringify({ REDIS_PASSWORD: "ChangeMe-Redis-1" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 142,
    startup: 'redis-server --dir /data --appendonly yes --requirepass "$REDIS_PASSWORD"',
  },
  {
    id: "mariadb-db",
    name: "MariaDB 11",
    description: "MariaDB with data in /data/mysql. Set MYSQL_ROOT_PASSWORD and optionally MYSQL_DATABASE / MYSQL_USER in env.",
    image: "mariadb:11",
    ports: JSON.stringify([{ port: 3306, protocol: "tcp" }]),
    env: JSON.stringify({ MYSQL_ROOT_PASSWORD: "ChangeMe-Maria-1", MYSQL_DATABASE: "app", MYSQL_USER: "app", MYSQL_PASSWORD: "ChangeMe-App-1" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 143,
    startup: 'mariadb-install-db --user=mysql --datadir=/data/mysql >/dev/null 2>&1 || true; exec mariadbd --user=mysql --datadir=/data/mysql --port=3306 --bind-address=0.0.0.0',
  },
  {
    id: "uptime-kuma",
    name: "Uptime Kuma",
    description: "Self-hosted uptime monitoring (HTTP 3001). First visit creates the admin account; data lives in /data.",
    image: "louislam/uptime-kuma:1",
    ports: JSON.stringify([{ port: 3001, protocol: "tcp" }]),
    env: JSON.stringify({ UPTIME_KUMA_PORT: "3001" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 151,
  },
  {
    id: "teamspeak",
    name: "TeamSpeak 3",
    description: "TeamSpeak 3 server (UDP 9987 voice, TCP 30033 file, TCP 10011 query). Privilege key appears in the console on first boot.",
    image: "teamspeak:3.13",
    ports: JSON.stringify([
      { port: 9987, protocol: "udp" },
      { port: 30033, protocol: "tcp" },
      { port: 10011, protocol: "tcp" },
    ]),
    env: JSON.stringify({ TS3SERVER_LICENSE: "accept" }),
    memory_mb: 512,
    cpus: 0.5,
    sort: 152,
  },
];

export const CUSTOM_EGG_ID = "custom";

// Nests group eggs in both the admin editor and the creation wizard.
const NEST_SEED: Nest[] = [
  { id: "minecraft", name: "Minecraft", sort: 10 },
  { id: "game-servers", name: "Game Servers", sort: 100 },
  { id: "javascript", name: "JavaScript / Node", sort: 110 },
  { id: "python", name: "Python", sort: 120 },
  { id: "web", name: "Web & Reverse Proxies", sort: 130 },
  { id: "databases", name: "Databases", sort: 140 },
  { id: "apps", name: "Apps & Tools", sort: 150 },
];

export function seedNests() {
  const ins = db.prepare(
    `INSERT INTO nests (id, name, sort) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort=excluded.sort`,
  );
  for (const n of NEST_SEED) ins.run(n.id, n.name, n.sort);
}

export function seedEggs() {
  const nestFor = (eggId: string) =>
    eggId.startsWith("minecraft")
      ? "minecraft"
      : eggId === "discord-js" || eggId === "nodejs-app"
        ? "javascript"
        : eggId === "discord-py" || eggId === "python-app"
          ? "python"
          : eggId === "nginx-web" || eggId === "caddy-web"
            ? "web"
            : eggId === "postgres-db" || eggId === "redis-db" || eggId === "mariadb-db"
              ? "databases"
              : eggId === "uptime-kuma" || eggId === "teamspeak"
                ? "apps"
                : "game-servers";
  const ins = db.prepare(
    `INSERT INTO eggs (id, name, description, image, ports, env, memory_mb, cpus, sort, nest_id, startup, rcon_port, install_image, install_script, startup_detect)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description,
       image=excluded.image, ports=excluded.ports, env=excluded.env,
       memory_mb=excluded.memory_mb, cpus=excluded.cpus, sort=excluded.sort, nest_id=excluded.nest_id,
       startup=excluded.startup, rcon_port=excluded.rcon_port,
       install_image=excluded.install_image, install_script=excluded.install_script,
       startup_detect=excluded.startup_detect`,
  );
  for (const e of EGG_SEED) {
    const lite = process.env.AETHER_CODESPACES === "true";
    const memory = lite ? Math.min(e.memory_mb, 1024) : e.memory_mb;
    const cpu = lite ? Math.min(e.cpus, 1) : e.cpus;
    ins.run(e.id, e.name, e.description, e.image, e.ports, e.env, memory, cpu, e.sort, nestFor(e.id), e.startup ?? null, e.rcon_port ?? null, e.install_image ?? null, e.install_script ?? null, e.startup_detect ?? null);
  }
}

export interface User {
  id: string;
  email: string;
  password_hash: string;
  role: "admin" | "user";
  created_at: number;
  display_name?: string | null;
  bio?: string | null;
  discord_id?: string | null;
  discord_username?: string | null;
  discord_avatar?: string | null;
  avatar_url?: string | null;
  totp_secret?: string | null;
  totp_enabled?: number | null;
}

// Existing databases may predate the startup / rcon_port egg columns.
try {
  db.exec("ALTER TABLE eggs ADD COLUMN startup TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE eggs ADD COLUMN rcon_port INTEGER");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE eggs ADD COLUMN install_image TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE eggs ADD COLUMN install_script TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE eggs ADD COLUMN startup_detect TEXT");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE eggs ADD COLUMN network_mode TEXT NOT NULL DEFAULT ''");
} catch { /* column exists */ }

// Servers remember the egg they came from (display + RCON resolution).
try {
  db.exec("ALTER TABLE servers ADD COLUMN egg_id TEXT");
} catch { /* column exists */ }

// ------------------------------------------------------- node token vault
// Daemon tokens are encrypted at rest (AES-256-GCM). The plaintext `token`
// column is migrated into `token_enc` on boot and cleared afterwards.
try {
  db.exec("ALTER TABLE nodes ADD COLUMN token_enc TEXT NOT NULL DEFAULT ''");
} catch { /* column exists */ }
try {
  db.exec("ALTER TABLE nodes ADD COLUMN token_hint TEXT NOT NULL DEFAULT ''");
} catch { /* column exists */ }

// Per-node switch for heartbeat webhooks (hidden/internal nodes can opt out).
try {
  db.exec("ALTER TABLE nodes ADD COLUMN heartbeat_enabled INTEGER NOT NULL DEFAULT 1");
} catch { /* column exists */ }

/** App-wide secret: AETHER_SECRET env or an auto-generated value in settings.
 *  Changing it invalidates stored node tokens — re-enter them in the admin UI. */
function resolveSecret(): string {
  const env = process.env.AETHER_SECRET;
  if (env && env.length >= 16) return env;
  const existing = (
    db.prepare("SELECT value FROM settings WHERE key = 'secret_key'").get() as
      | { value: string }
      | undefined
  )?.value;
  if (existing) return existing;
  const generated = crypto.randomBytes(32).toString("hex");
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('secret_key', ?) ON CONFLICT(key) DO NOTHING",
  ).run(generated);
  return (
    (db.prepare("SELECT value FROM settings WHERE key = 'secret_key'").get() as { value: string }).value
  );
}

const TOKEN_KEY = deriveKey(resolveSecret());

export function encryptNodeToken(plaintext: string): string {
  return encrypt(TOKEN_KEY, plaintext);
}

export function decryptNodeToken(blob: string): string {
  return decrypt(TOKEN_KEY, blob);
}

export function maskToken(plaintext: string): string {
  return tokenHint(plaintext);
}

/** Sign a short-lived, narrowly scoped daemon/SFTP credential. Only the panel
 *  knows TOKEN_KEY, so a leaked scoped token cannot be turned into a node token. */
export function signScopedToken(
  nodeId: string,
  scopes: string[],
  opts: { server?: string; ttlMs?: number } = {},
): string {
  const payload = {
    n: nodeId,
    s: scopes,
    e: Date.now() + (opts.ttlMs ?? 10 * 60_000),
    ...(opts.server ? { r: opts.server } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_KEY).update(`as1.${body}`).digest("base64url");
  return `as1.${body}.${sig}`;
}

/** Generic app-secret encryption for stored database credentials. */
export const encryptSecret = encryptNodeToken;
export const decryptSecret = decryptNodeToken;

// One-time migration: plaintext tokens move into the encrypted column.
{
  const stale = db
    .prepare("SELECT id, token, token_enc FROM nodes WHERE token != ''")
    .all() as Array<{ id: string; token: string; token_enc: string }>;
  for (const row of stale) {
    db.prepare("UPDATE nodes SET token_enc = ?, token_hint = ?, token = '' WHERE id = ?").run(
      encryptNodeToken(row.token),
      tokenHint(row.token),
      row.id,
    );
  }
}

export interface Node {
  id: string;
  name: string;
  host: string;
  daemon_port: number;
  /** Runtime plaintext, resolved from token_enc — never persisted as-is. */
  token: string;
  token_hint?: string;
  created_at: number;
  heartbeat_enabled?: number | null;
}

export interface NodeRow {
  id: string;
  name: string;
  host: string;
  daemon_port: number;
  token: string;
  token_enc: string;
  token_hint: string;
  created_at: number;
  heartbeat_enabled: number;
}

export function nodeFromRow(row: NodeRow): Node {
  const token = row.token_enc ? decryptNodeToken(row.token_enc) : row.token;
  return { ...row, token, token_hint: row.token_hint || tokenHint(token) };
}

export function allNodeRows(): NodeRow[] {
  return db.prepare("SELECT * FROM nodes ORDER BY created_at").all() as NodeRow[];
}

export interface Server {
  id: string;
  name: string;
  user_id: string;
  node_id: string;
  image: string;
  env: string;
  port: number | null;
  memory_mb: number | null;
  cpus: number | null;
  command: string | null;
  created_at: number;
  backup_every_hours: number;
  last_backup_at: number | null;
  ports: string;
  egg_id?: string | null;
  suspended?: number | null;
  disk_limit_mb?: number | null;
  network_mode?: string | null;
}

// Existing databases may predate the ports column (egg presets send multiple
// tcp/udp bindings; the single port column stays for display compatibility).
try {
  db.exec("ALTER TABLE servers ADD COLUMN ports TEXT NOT NULL DEFAULT '[]'");
} catch {
  /* column exists */
}

// Existing databases may predate the scheduled-backup columns.
try {
  db.exec("ALTER TABLE servers ADD COLUMN backup_every_hours INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column exists */
}
try {
  db.exec("ALTER TABLE servers ADD COLUMN last_backup_at INTEGER");
} catch {
  /* column exists */
}

// Suspension and per-server disk quotas.
try {
  db.exec("ALTER TABLE servers ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column exists */
}
try {
  db.exec("ALTER TABLE servers ADD COLUMN disk_limit_mb INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column exists */
}
try {
  db.exec("ALTER TABLE servers ADD COLUMN network_mode TEXT NOT NULL DEFAULT ''");
} catch {
  /* column exists */
}

// Existing databases predate the account self-service profile fields.
try {
  db.exec("ALTER TABLE users ADD COLUMN display_name TEXT");
} catch {
  /* column exists */
}
try {
  db.exec("ALTER TABLE users ADD COLUMN bio TEXT");
} catch {
  /* column exists */
}
try {
  db.exec("ALTER TABLE users ADD COLUMN discord_id TEXT");
} catch {
  /* column exists */
}

// Eggs may predate nests — add the column first...
try {
  db.exec("ALTER TABLE eggs ADD COLUMN nest_id TEXT NOT NULL DEFAULT ''");
} catch {
  /* column exists */
}

// nests must exist AND be seeded before the backfill picks a nest id.
seedNests();

{
  const nestIds = new Set(
    (db.prepare("SELECT id FROM nests").all() as Nest[]).map((n) => n.id),
  );
  if (nestIds.size > 0) {
    const orphan = db
      .prepare("SELECT id FROM eggs WHERE nest_id = '' OR nest_id IS NULL")
      .all() as Array<{ id: string }>;
    for (const { id } of orphan) {
      const nestId = nestIds.has("minecraft") && id.startsWith("minecraft") ? "minecraft" : [...nestIds][0];
      db.prepare("UPDATE eggs SET nest_id = ? WHERE id = ?").run(nestId, id);
    }
  }
}

seedEggs();

/* ------------------------------------------------------------- branding */

export interface Branding {
  panelName: string;
  tagline: string;
  logoUrl: string;
  faviconUrl: string;
}

const BRANDING_DEFAULTS: Branding = {
  panelName: "Aether Panel",
  tagline: "Game servers, handled.",
  logoUrl: "",
  faviconUrl: "",
};

export function getBranding(): Branding {
  const rows = db.prepare("SELECT key, value FROM settings").all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const pick = (key: keyof typeof BRANDING_DEFAULTS) => {
    const raw = map.get(key);
    return raw && raw.trim() !== "" ? raw : BRANDING_DEFAULTS[key];
  };
  return {
    panelName: pick("panelName"),
    tagline: pick("tagline"),
    logoUrl: pick("logoUrl"),
    faviconUrl: pick("faviconUrl"),
  };
}

export function setBranding(patch: Partial<Record<keyof Branding, string>>): Branding {
  const clean: Record<string, string> = {};
  for (const k of ["panelName", "tagline", "logoUrl", "faviconUrl"] as const) {
    const v = patch[k];
    if (typeof v !== "string") continue;
    const t = v.trim().slice(0, 300);
    // Clearing the name would break the whole UI, so keep a sane fallback.
    clean[k] = t === "" && k === "panelName" ? BRANDING_DEFAULTS.panelName : t;
  }
  const upsert = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  );
  for (const [k, v] of Object.entries(clean)) upsert.run(k, v);
  return getBranding();
}

/** Generic key/value settings for things like OAuth credentials. */
export function getSetting(key: string): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? "";
}

export function setSetting(key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export function deleteSetting(key: string): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(key);
}
