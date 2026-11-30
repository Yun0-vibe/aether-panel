import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { db, getSetting, type User } from "./db.js";

const SESSION_DAYS = 30;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64).toString("hex");
  const a = Buffer.from(candidate, "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const COOKIE = "ae_session";

export function createSession(reply: FastifyReply, userId: string) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  db.prepare(
    "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)",
  ).run(token, userId, expires);
  const forwarded = String((reply.request.headers["x-forwarded-proto"] as string) ?? "").split(",")[0].trim();
  const secure = Boolean(process.env.AETHER_PANEL_TLS_CERT) || forwarded === "https";
  reply.setCookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure,
    path: "/",
    expires: new Date(expires),
  });
}

export function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[COOKIE];
  if (token) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  }
  reply.clearCookie(COOKIE, { path: "/" });
}

// Guard: attaches req.user for valid sessions (or API keys), else rejects.
export function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  const user = lookupUser(req);
  if (!user) {
    reply.status(401).send({ error: "unauthorized" });
    return false;
  }
  (req as any).user = user;

  // Two-factor policy: accounts without an authenticator or passkey may still
  // reach their own account pages (so they can enrol) but nothing else.
  if (!(req as any).authViaApiKey && getSetting("require_2fa") === "true" && !hasSecondFactor(user.id)) {
    const url = req.url.split("?")[0];
    const allow = ["/api/account", "/api/auth", "/api/branding", "/healthz"];
    if (!allow.some((p) => url === p || url.startsWith(p + "/"))) {
      reply.status(403).send({
        error: "two-factor authentication is required — set it up in Profile → Security",
        mfaSetupRequired: true,
      });
      return false;
    }
  }
  return true;
}

/** True when the account has at least one second factor enrolled. */
export function hasSecondFactor(userId: string): boolean {
  const row = db.prepare("SELECT totp_enabled FROM users WHERE id = ?").get(userId) as
    | { totp_enabled: number | null }
    | undefined;
  if (row?.totp_enabled) return true;
  const pk = db.prepare("SELECT COUNT(*) AS c FROM passkeys WHERE user_id = ?").get(userId) as { c: number };
  return pk.c > 0;
}

/** API key tokens are `ae_` + 40 hex chars; only the SHA-256 hash is stored. */
export function hashApiKey(key: string): string {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

export function newApiKey(): string {
  return `ae_${crypto.randomBytes(20).toString("hex")}`;
}


export function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (!requireAuth(req, reply)) return false;
  const user = (req as any).user as User;
  if (user.role !== "admin") {
    reply.status(403).send({ error: "admin only" });
    return false;
  }
  return true;
}

export function lookupUser(req: FastifyRequest): User | null {
  const token = req.cookies[COOKIE];
  if (token) {
    const row = db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at > ?`,
      )
      .get(token, Date.now()) as User | undefined;
    if (row) return row;
  }

  // API key auth for scripts and integrations.
  const header = String(req.headers.authorization ?? "");
  if (!header.startsWith("Bearer ")) return null;
  const key = header.slice(7).trim();
  if (!key.startsWith("ae_")) return null;
  const row = db
    .prepare(
      `SELECT u.* FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?`,
    )
    .get(hashApiKey(key)) as User | undefined;
  if (!row) return null;
  (req as any).authViaApiKey = true;
  db.prepare("UPDATE api_keys SET last_used_at = ? WHERE key_hash = ?").run(Date.now(), hashApiKey(key));
  return row;
}

export function publicUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    role: u.role,
    displayName: u.display_name ?? u.email.split("@")[0],
    bio: u.bio ?? "",
    avatarUrl: u.avatar_url ?? null,
    discordId: u.discord_id ?? null,
    discordUsername: u.discord_username ?? null,
    discordAvatar: u.discord_avatar ?? null,
    totpEnabled: Boolean(u.totp_enabled),
    createdAt: u.created_at,
  };
}
