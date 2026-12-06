import crypto from "node:crypto";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyRequest } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { setWsServer } from "./console.js";
import {
  COOKIE,
  createSession,
  destroySession,
  hashPassword,
  hasSecondFactor,
  hashApiKey,
  lookupUser,
  newApiKey,
  publicUser,
  requireAdmin,
  requireAuth,
  verifyPassword,
} from "./auth.js";
import { daemonAuthHeader, daemonFetch, daemonFetchLong, daemonBase, specFromServer, statuses } from "./daemon.js";
import {
  db,
  allNodeRows,
  nodeFromRow,
  encryptNodeToken,
  encryptSecret,
  decryptSecret,
  signScopedToken,
  maskToken,
  deleteSetting,
  getBranding,
  getSetting,
  setBranding,
  setSetting,
  uploadsDir,
  type Egg,
  type Nest,
  type Node,
  type Server,
  type User,
  CUSTOM_EGG_ID,
} from "./db.js";
import { accessFor, can, subuserServerIds } from "./access.js";
import { logActivity } from "./activity.js";
import { rateLimit } from "./ratelimit.js";
import { registerExtensions } from "./extensions.js";
import { registerFilesBackups } from "./files-backups.js";
import { createHaLease } from "./ha.js";
import { startScheduler } from "./scheduler.js";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp.js";
import { smtpConfig, smtpConfigured, sendMail } from "./mailer.js";
import { s3Config, s3Enabled, s3Get, s3List, s3Test } from "./s3.js";
import { webhookConfig, webhookEnabled, testWebhook, DEFAULT_EVENTS } from "./webhooks.js";
import { heartbeatConfig, saveHeartbeatConfig, sendHeartbeat } from "./heartbeat.js";
import { backupDatabase, backupDir, dbBackupConfig, saveDbBackupConfig } from "./dbbackup.js";
import QRCode from "qrcode";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const tlsCertFile = process.env.AETHER_PANEL_TLS_CERT;
const tlsKeyFile = process.env.AETHER_PANEL_TLS_KEY;
const app = Fastify({
  logger: false,
  trustProxy: true,
  ...(tlsCertFile && tlsKeyFile
    ? { https: { cert: fs.readFileSync(tlsCertFile), key: fs.readFileSync(tlsKeyFile) } }
    : {}),
});
app.register(cookie);
registerFilesBackups(app);
registerExtensions(app);

const id = () => crypto.randomUUID();
const now = () => Date.now();

type Authed = FastifyRequest & { user: User };

// Short-lived MFA handoff (password ok, waiting for the TOTP code) and
// WebAuthn challenge storage. In-memory is fine: they live for minutes.
const mfaPending = new Map<string, { userId: string; exp: number }>();
const regChallenges = new Map<string, string>(); // userId -> challenge
const reauthTokens = new Map<string, { userId: string; exp: number }>();
type AuthChallenge = { kind: "login" } | { kind: "reauth"; userId: string };
const authChallenges = new Map<string, AuthChallenge>();
const oauthStates = new Map<string, { userId?: string; exp: number }>();

const REAUTH_TTL = 10 * 60_000;

function pruneMaps() {
  const t = Date.now();
  for (const [k, v] of mfaPending) if (v.exp < t) mfaPending.delete(k);
  for (const [k, v] of oauthStates) if (v.exp < t) oauthStates.delete(k);
  for (const [k, v] of reauthTokens) if (v.exp < t) reauthTokens.delete(k);
}

/** WebAuthn puts the challenge inside clientDataJSON (base64url), not as a
 *  flat field on the assertion — this is the correct way to recover it. */
function clientChallenge(resp: { response?: { clientDataJSON?: string } } | undefined): string {
  try {
    const cd = JSON.parse(Buffer.from(String(resp?.response?.clientDataJSON ?? ""), "base64url").toString("utf8")) as { challenge?: string };
    return String(cd.challenge ?? "");
  } catch {
    return "";
  }
}

/** Sensitive operations (password change, viewing/managing passkeys) demand a
 *  fresh step-up verification: passkey assertion or TOTP code (or password for
 *  accounts with neither). */
function reauthOk(req: FastifyRequest, user: User): boolean {
  const tok = (req.headers["x-ae-reauth"] as string) || "";
  const entry = reauthTokens.get(tok);
  return Boolean(entry && entry.userId === user.id && entry.exp > Date.now());
}

function originOf(req: FastifyRequest): string {
  const cfg = process.env.AETHER_PUBLIC_ORIGIN?.replace(/\/+$/, "");
  if (cfg) return cfg;
  const proto = (req.headers["x-forwarded-proto"] as string) || req.protocol || "http";
  const host = (req.headers["x-forwarded-host"] as string) || req.headers.host || "localhost:3000";
  return `${proto}://${host}`;
}

function rpIdOf(origin: string): string {
  try {
    return new URL(origin).hostname; // WebAuthn rpID is a bare hostname, no port
  } catch {
    return "localhost";
  }
}

// ---------------------------------------------------------------- auth

/** Sign-ups are open by default; admins can flip them off from the Users tab
 *  (stored as the "allow_register" setting) or force-close via
 *  AETHER_OPEN_REGISTER=false. The very first account is always allowed —
 *  someone has to be able to become admin. */
function registrationOpen(userCount: number): boolean {
  if (userCount === 0) return true;
  const setting = getSetting("allow_register");
  if (setting === "true") return true;
  if (setting === "false") return false;
  const env = process.env.AETHER_OPEN_REGISTER;
  if (env !== undefined) return env === "true";
  return true;
}

/** Admins can make a second factor mandatory; accounts without one are told
 *  to enrol but keep access to their own account pages. */
const require2fa = () => getSetting("require_2fa") === "true";

function mfaSetupRequired(user: User): boolean {
  return require2fa() && !hasSecondFactor(user.id);
}

function authEnvelope(user: User) {
  return {
    user: publicUser(user),
    require2fa: require2fa(),
    mfaSetupRequired: mfaSetupRequired(user),
  };
}


app.get("/api/admin/registration", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const userCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as any).c as number;
  const setting = getSetting("allow_register");
  return {
    open: registrationOpen(userCount),
    firstUser: userCount === 0,
    source: setting === "true" || setting === "false" ? "panel" : process.env.AETHER_OPEN_REGISTER !== undefined ? "env" : "default",
  };
});

app.patch("/api/admin/registration", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as { open?: boolean };
  if (typeof body.open !== "boolean") {
    return reply.status(400).send({ error: "open (boolean) is required" });
  }
  setSetting("allow_register", String(body.open));
  return { open: body.open };
});

app.post("/api/auth/register", { preHandler: rateLimit({ name: "register", max: 10, windowMs: 60_000 }) }, async (req, reply) => {
  const body = (req.body ?? {}) as { email?: string; password?: string };
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  if (!email || !password) {
    return reply.status(400).send({ error: "email and password are required" });
  }
  if (password.length < 8) {
    return reply.status(400).send({ error: "password must be at least 8 characters" });
  }
  const userCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as any).c as number;
  if (!registrationOpen(userCount)) {
    return reply
      .status(403)
      .send({ error: "registration is closed; ask an admin to create your account" });
  }
  if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
    return reply.status(409).send({ error: "email already registered" });
  }
  const user: User = {
    id: id(),
    email,
    password_hash: hashPassword(password),
    role: userCount === 0 ? "admin" : "user",
    created_at: now(),
  };
  db.prepare(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(user.id, user.email, user.password_hash, user.role, user.created_at);
  logActivity(user, user.role === "admin" ? "user.bootstrap_admin" : "user.register", user.email, {}, req.ip);
  createSession(reply, user.id);
  return authEnvelope(user);
});

app.post("/api/auth/login", { preHandler: rateLimit({ name: "login", max: 15, windowMs: 60_000 }) }, async (req, reply) => {
  const body = (req.body ?? {}) as { email?: string; password?: string; totp?: string; mfaToken?: string };
  let row: User | undefined;

  // Two paths into this endpoint: full credentials, or a short-lived
  // mfaToken handed out when the password step already succeeded.
  if (body.mfaToken) {
    const pending = mfaPending.get(body.mfaToken);
    if (!pending || pending.exp < Date.now()) {
      return reply.status(401).send({ error: "mfa session expired — sign in again" });
    }
    mfaPending.delete(body.mfaToken);
    row = db.prepare("SELECT * FROM users WHERE id = ?").get(pending.userId) as User | undefined;
  } else {
    const email = (body.email ?? "").trim().toLowerCase();
    row = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as User | undefined;
    if (!row) return reply.status(401).send({ error: "invalid credentials" });
    const password = body.password ?? "";
    const firstCode = String(body.totp ?? "").trim();
    if (password !== "") {
      // Standard path: something you know.
      if (!verifyPassword(password, row.password_hash)) {
        return reply.status(401).send({ error: "invalid credentials" });
      }
    } else if (!(row.totp_enabled && firstCode)) {
      // No password: authenticator-code sign-in (something you have) is the
      // only credential-less factor we accept — anything else is a fail.
      return reply.status(401).send({ error: "invalid credentials" });
    }
  }
  if (row?.totp_enabled) {
    const code = String(body.totp ?? "").trim();
    if (!code) {
      const token = crypto.randomBytes(16).toString("hex");
      mfaPending.set(token, { userId: row.id, exp: Date.now() + 5 * 60_000 });
      return reply.status(401).send({ error: "totp_required", mfaToken: token, totpRequired: true });
    }
    if (!verifyTotp(row.totp_secret ?? "", code)) {
      return reply.status(401).send({ error: "invalid authenticator code" });
    }
  }
  if (!row) return reply.status(401).send({ error: "invalid credentials" });
  createSession(reply, row.id);
  logActivity(row, "user.login", row.email, {}, req.ip);
  return authEnvelope(row);
});

app.post("/api/auth/logout", async (req, reply) => {
  destroySession(req, reply);
  return { ok: true };
});

app.get("/api/auth/me", async (req, reply) => {
  const user = lookupUser(req);
  if (!user) return reply.status(401).send({ error: "unauthorized" });
  return authEnvelope(user);
});

/* ------------------------------------------------------------ password reset */

app.post("/api/auth/forgot-password", { preHandler: rateLimit({ name: "forgot", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!smtpConfigured()) {
    return reply.status(503).send({ error: "Password reset email is not configured. Ask an admin to set up SMTP." });
  }
  const email = String(((req.body ?? {}) as { email?: string }).email ?? "").trim().toLowerCase();
  if (!email) return reply.status(400).send({ error: "email is required" });
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as User | undefined;
  // Always report success — never reveal whether an account exists.
  if (!user) return { ok: true };

  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  db.prepare("DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?").run(user.id, now());
  db.prepare(
    "INSERT INTO password_resets (token_hash, user_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)",
  ).run(tokenHash, user.id, now() + 60 * 60_000, now());

  const link = `${originOf(req).replace(/\/+$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
  const panel = getBranding().panelName;
  try {
    await sendMail({
      to: user.email,
      subject: `Reset your ${panel} password`,
      text: [
        `Someone requested a password reset for your ${panel} account.`,
        "",
        "Open this link to choose a new password (valid for one hour):",
        link,
        "",
        "If you did not request this, you can safely ignore this email.",
      ].join("\n"),
      html: `<p>Someone requested a password reset for your <b>${panel}</b> account.</p>
<p><a href="${link}">Choose a new password</a> — the link is valid for one hour.</p>
<p>If you did not request this, you can safely ignore this email.</p>`,
    });
  } catch (e) {
    db.prepare("DELETE FROM password_resets WHERE token_hash = ?").run(tokenHash);
    return reply.status(502).send({ error: e instanceof Error ? `Could not send reset email: ${e.message}` : "Could not send reset email" });
  }
  logActivity(user, "user.password_reset_request", user.email, {}, req.ip);
  return { ok: true };
});

app.post("/api/auth/reset-password", { preHandler: rateLimit({ name: "reset", max: 10, windowMs: 60_000 }) }, async (req, reply) => {
  const body = (req.body ?? {}) as { token?: string; password?: string };
  const token = String(body.token ?? "").trim();
  const password = String(body.password ?? "");
  if (!token) return reply.status(400).send({ error: "reset token is required" });
  if (password.length < 8) return reply.status(400).send({ error: "password must be at least 8 characters" });
  const tokenHash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  const reset = db
    .prepare("SELECT * FROM password_resets WHERE token_hash = ? AND used = 0 AND expires_at > ?")
    .get(tokenHash, now()) as { user_id: string } | undefined;
  if (!reset) return reply.status(400).send({ error: "this reset link is invalid or has expired" });
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(reset.user_id) as User | undefined;
  if (!user) return reply.status(400).send({ error: "account no longer exists" });
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), user.id);
  db.prepare("UPDATE password_resets SET used = 1 WHERE token_hash = ?").run(tokenHash);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  db.prepare("DELETE FROM api_keys WHERE user_id = ?").run(user.id);
  logActivity(user, "user.password_reset", user.email, {}, req.ip);
  return { ok: true };
});

/* ------------------------------------------------------------ discord oauth */

interface DiscordConfig { clientId: string; clientSecret: string; redirectEnv?: string }

/** Credentials come from the admin portal (settings table) or .env as fallback
 *  — so users can wire Discord up entirely from the UI. */
function discordConfig(): DiscordConfig | null {
  const clientId = getSetting("discord_client_id") || process.env.DISCORD_CLIENT_ID || "";
  const clientSecret = getSetting("discord_client_secret") || process.env.DISCORD_CLIENT_SECRET || "";
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectEnv: process.env.DISCORD_REDIRECT_URI || "" };
}

const discordConfigured = (): boolean => discordConfig() !== null;

app.get("/api/auth/discord/status", async () => {
  if (discordConfigured()) {
    const viaPanel = Boolean(getSetting("discord_client_id"));
    return { enabled: true, source: viaPanel ? "panel" : "env" };
  }
  return { enabled: false, source: "none" };
});

// Where the redirect URL must point — shown in the admin portal for copy-paste
// into the Discord developer portal.
app.get("/api/admin/discord/redirect", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  return { redirectUri: `${originOf(req)}/api/auth/discord/callback` };
});

app.get("/api/admin/discord", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const panelId = getSetting("discord_client_id");
  const panelSecret = getSetting("discord_client_secret");
  const envConfig = process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET ? true : false;
  return {
    enabled: discordConfigured(),
    source: panelId ? "panel" : envConfig ? "env" : "none",
    clientId: panelId || (envConfig ? process.env.DISCORD_CLIENT_ID : ""),
    secretMask: panelSecret || process.env.DISCORD_CLIENT_SECRET
      ? "••••••••" + ((panelSecret || process.env.DISCORD_CLIENT_SECRET) as string).slice(-4)
      : "",
    hasPanelOverride: Boolean(panelId || panelSecret),
    redirectUri: `${originOf(req)}/api/auth/discord/callback`,
  };
});

// Save (or clear) panel-level credentials. Empty strings clear the override so
// .env values take over again.
app.patch("/api/admin/discord", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as { clientId?: string; clientSecret?: string };
  const clientId = String(body.clientId ?? "").trim();
  const clientSecret = String(body.clientSecret ?? "");
  if (clientId === "" && clientSecret === "") {
    deleteSetting("discord_client_id");
    deleteSetting("discord_client_secret");
  } else {
    if (!clientId || !/^\d{15,25}$/.test(clientId)) {
      return reply.status(400).send({ error: "Client ID looks wrong — Discord application IDs are a long number" });
    }
    if (!clientSecret || clientSecret.length < 20) {
      return reply.status(400).send({ error: "Client Secret looks wrong — copy the full secret from the Discord developer portal" });
    }
    setSetting("discord_client_id", clientId);
    setSetting("discord_client_secret", clientSecret);
  }
  const fresh = discordConfig();
  return {
    enabled: fresh !== null,
    source: getSetting("discord_client_id") ? "panel" : process.env.DISCORD_CLIENT_ID ? "env" : "none",
  };
});

// Start the OAuth flow. If a session is present it links that account,
// otherwise it is a sign-in attempt resolved by discord_id.
app.get("/api/auth/discord", { preHandler: rateLimit({ name: "discord", max: 20, windowMs: 60_000 }) }, async (req, reply) => {
  const dc = discordConfig();
  if (!dc) {
    return reply.status(501).send({ error: "Discord OAuth is not configured yet — set it up in the admin portal (or DISCORD_CLIENT_ID/SECRET in .env)" });
  }
  pruneMaps();
  const me = lookupUser(req);
  const state = crypto.randomBytes(24).toString("hex");
  oauthStates.set(state, { userId: me?.id, exp: Date.now() + 10 * 60_000 });
  const params = new URLSearchParams({
    client_id: dc.clientId,
    redirect_uri: dc.redirectEnv || `${originOf(req)}/api/auth/discord/callback`,
    response_type: "code",
    scope: "identify",
    state,
    prompt: "consent",
  });
  return reply.redirect(`https://discord.com/oauth2/authorize?${params}`, 302);
});

app.get("/api/auth/discord/callback", async (req, reply) => {
  const origin = originOf(req);
  const dc0 = discordConfig();
  if (!dc0) return reply.redirect(`${origin}/login?discord=unconfigured`, 302);
  const q = (req.query ?? {}) as { code?: string; state?: string; error?: string };
  const state = q.state ?? "";
  const entry = oauthStates.get(state);
  oauthStates.delete(state);
  if (q.error || !q.code || !entry || entry.exp < Date.now()) {
    return reply.redirect(`${origin}/login?discord=expired`, 302);
  }
  try {
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: dc0.clientId,
        client_secret: dc0.clientSecret,
        grant_type: "authorization_code",
        code: q.code,
        redirect_uri: dc0.redirectEnv || `${origin}/api/auth/discord/callback`,
      }),
    });
    if (!tokenRes.ok) return reply.redirect(`${origin}/login?discord=token`, 302);
    const access = ((await tokenRes.json()) as { access_token?: string }).access_token ?? "";
    const meRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${access}` },
    });
    if (!meRes.ok) return reply.redirect(`${origin}/login?discord=profile`, 302);
    const du = (await meRes.json()) as { id: string; username: string; discriminator?: string; avatar?: string | null };
    const avatar = du.avatar ? `https://cdn.discordapp.com/avatars/${du.id}/${du.avatar}.png?size=64` : null;
    const handle = du.discriminator && du.discriminator !== "0" ? `${du.username}#${du.discriminator}` : du.username;

    if (entry.userId) {
      // LINK: attach discord identity to the signed-in user.
      const clash = db.prepare("SELECT id FROM users WHERE discord_id = ? AND id != ?").get(du.id, entry.userId);
      if (clash) return reply.redirect(`${origin}/profile?discord=taken`, 302);
      db.prepare("UPDATE users SET discord_id = ?, discord_username = ?, discord_avatar = ? WHERE id = ?").run(du.id, handle, avatar, entry.userId);
      return reply.redirect(`${origin}/profile?discord=linked`, 302);
    }

    // SIGN-IN: find the account this discord identity belongs to.
    const linked = db.prepare("SELECT * FROM users WHERE discord_id = ?").get(du.id) as User | undefined;
    if (!linked) return reply.redirect(`${origin}/login?discord=notlinked`, 302);
    createSession(reply, linked.id);
    return reply.redirect(`${origin}/`, 302);
  } catch {
    return reply.redirect(`${origin}/login?discord=error`, 302);
  }
});

app.post("/api/account/discord/unlink", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  db.prepare("UPDATE users SET discord_id = NULL, discord_username = NULL, discord_avatar = NULL WHERE id = ?").run(user.id);
  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as User;
  return { user: publicUser(fresh) };
});

/* ------------------------------------------------------------ totp 2fa */

app.post("/api/account/totp/setup", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  if (user.totp_enabled) return reply.status(400).send({ error: "2FA is already enabled" });
  const secret = newTotpSecret();
  db.prepare("UPDATE users SET totp_secret = ?, totp_enabled = 0 WHERE id = ?").run(secret, user.id);
  const branding = getBranding();
  const uri = otpauthUri({ label: user.email, secret, issuer: branding.panelName });
  return { secret, otpauth: uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220, color: { dark: "#e8eefc", light: "#0d1424" } }) };
});

app.post("/api/account/totp/enable", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as { code?: string };
  if (!user.totp_secret) return reply.status(400).send({ error: "run setup first" });
  if (user.totp_enabled) return reply.status(400).send({ error: "2FA is already enabled" });
  if (!verifyTotp(user.totp_secret, String(body.code ?? ""))) {
    return reply.status(401).send({ error: "invalid code — check your authenticator" });
  }
  db.prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").run(user.id);
  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as User;
  const token = crypto.randomBytes(24).toString("hex");
  reauthTokens.set(token, { userId: user.id, exp: Date.now() + REAUTH_TTL });
  return { user: publicUser(fresh), reauthToken: token, expiresIn: REAUTH_TTL };
});

app.post("/api/account/totp/disable", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as { password?: string };
  if (!verifyPassword(String(body.password ?? ""), user.password_hash)) {
    return reply.status(403).send({ error: "wrong password" });
  }
  db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0 WHERE id = ?").run(user.id);
  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as User;
  return { user: publicUser(fresh) };
});

/* ------------------------------------------------------------ passkeys (webauthn) */

interface PasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: string;
  counter: number;
  device_type: string;
  backed_up: number;
  transports: string;
  created_at: number;
  last_used_at: number | null;
}

function passkeyView(p: PasskeyRow) {
  return {
    id: p.id,
    name: `Key · ${p.credential_id.slice(-10)}`,
    deviceType: p.device_type,
    backedUp: Boolean(p.backed_up),
    createdAt: p.created_at,
    lastUsedAt: p.last_used_at,
  };
}

app.get("/api/account/passkeys", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  if (!reauthOk(req, user)) return reply.status(403).send({ error: "Verify with your passkey or authenticator to view passkeys", reauthRequired: true });
  const rows = db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at DESC").all(user.id) as PasskeyRow[];
  return { passkeys: rows.map(passkeyView) };
});

// Enrollment is allowed without step-up for accounts with NO second factor yet
// (chicken-and-egg: you can't verify to add your first factor). Registering a
// passkey / confirming a TOTP code proves possession, so we treat it as a
// verified identity and issue a reauth token in the response.
async function enrollOk(req: FastifyRequest, user: User): Promise<boolean> {
  const pk = (db.prepare("SELECT COUNT(*) AS c FROM passkeys WHERE user_id = ?").get(user.id) as any).c as number;
  if (reauthOk(req, user)) return true;
  return pk === 0 && !user.totp_enabled;
}

app.post("/api/account/passkeys/options", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  if (!(await enrollOk(req, user))) return reply.status(403).send({ error: "Verify with your passkey or authenticator first", reauthRequired: true });
  const origin = originOf(req);
  const rpID = rpIdOf(origin);
  const existing = db.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?").all(user.id) as PasskeyRow[];
  const options = await generateRegistrationOptions({
    rpName: `${getBranding().panelName} passkey`,
    rpID,
    userID: new TextEncoder().encode(user.id),
    userName: user.email,
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({
      id: p.credential_id,
      transports: p.transports ? (p.transports.split(",") as ("usb" | "ble" | "nfc" | "internal" | "hybrid")[]) : undefined,
    })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  regChallenges.set(user.id, options.challenge);
  return { options, origin, rpID };
});

app.post("/api/account/passkeys/register", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  if (!(await enrollOk(req, user))) return reply.status(403).send({ error: "Verify with your passkey or authenticator first", reauthRequired: true });
  const origin = originOf(req);
  const expectedChallenge = regChallenges.get(user.id);
  if (!expectedChallenge) return reply.status(400).send({ error: "no registration in progress" });
  try {
    const verification = await verifyRegistrationResponse({
      response: (req.body as any).response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpIdOf(origin),
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) {
      return reply.status(400).send({ error: "passkey registration failed" });
    }
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const transports = (verification.registrationInfo as { credentialTransports?: string[] }).credentialTransports ?? [];
    db.prepare(
      `INSERT INTO passkeys (id, user_id, credential_id, public_key, counter, device_type, backed_up, transports, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id(),
      user.id,
      credential.id,
      Buffer.from(credential.publicKey).toString("base64"),
      credential.counter,
      credentialDeviceType,
      credentialBackedUp ? 1 : 0,
      (transports as string[]).join(","),
      now(),
    );
    regChallenges.delete(user.id);
    const rows = db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at DESC").all(user.id) as PasskeyRow[];
    const token = crypto.randomBytes(24).toString("hex");
    reauthTokens.set(token, { userId: user.id, exp: Date.now() + REAUTH_TTL });
    return { verified: true, passkeys: rows.map(passkeyView), reauthToken: token, expiresIn: REAUTH_TTL };
  } catch (e) {
    return reply.status(400).send({ error: e instanceof Error ? e.message : "passkey registration failed" });
  }
});

app.delete("/api/account/passkeys/:pid", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  if (!reauthOk(req, user)) return reply.status(403).send({ error: "Verify with your passkey or authenticator first", reauthRequired: true });
  const row = db.prepare("SELECT * FROM passkeys WHERE id = ? AND user_id = ?").get((req.params as any).pid, user.id) as PasskeyRow | undefined;
  if (!row) return reply.status(404).send({ error: "passkey not found" });
  db.prepare("DELETE FROM passkeys WHERE id = ?").run(row.id);
  const rows = db.prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at DESC").all(user.id) as PasskeyRow[];
  return { passkeys: rows.map(passkeyView) };
});

// Passwordless sign-in challenge (discoverable credentials — no email needed).
app.post("/api/auth/passkey/options", { preHandler: rateLimit({ name: "pk-options", max: 30, windowMs: 60_000 }) }, async (req, reply) => {
  const origin = originOf(req);
  const options = await generateAuthenticationOptions({
    rpID: rpIdOf(origin),
    userVerification: "required",
  });
  authChallenges.set(options.challenge, { kind: "login" });
  setTimeout(() => authChallenges.delete(options.challenge), 5 * 60_000);
  return { options, origin, rpID: rpIdOf(origin) };
});

app.post("/api/auth/passkey/login", { preHandler: rateLimit({ name: "pk-login", max: 15, windowMs: 60_000 }) }, async (req, reply) => {
  const origin = originOf(req);
  const rpID = rpIdOf(origin);
  const body = (req.body ?? {}) as { response?: any };
  if (!body.response?.id) return reply.status(400).send({ error: "missing response" });
  const row = db.prepare("SELECT * FROM passkeys WHERE credential_id = ?").get(body.response.id) as PasskeyRow | undefined;
  if (!row) return reply.status(401).send({ error: "unknown passkey" });
  try {
    const challenge = clientChallenge(body.response);
    const entry = authChallenges.get(challenge);
    if (entry?.kind !== "login") return reply.status(401).send({ error: "expired sign-in attempt — try again" });
    const verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: row.credential_id,
        publicKey: new Uint8Array(Buffer.from(row.public_key, "base64")),
        counter: row.counter,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) return reply.status(401).send({ error: "passkey verification failed" });
    authChallenges.delete(challenge);
    db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(verification.authenticationInfo.newCounter, now(), row.id);
    const pkUser = db.prepare("SELECT * FROM users WHERE id = ?").get(row.user_id) as User;
    logActivity(pkUser, "user.login_passkey", pkUser.email, {}, req.ip);
    createSession(reply, row.user_id);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(row.user_id) as User;
    return authEnvelope(user);
  } catch (e) {
    return reply.status(400).send({ error: e instanceof Error ? e.message : "passkey verification failed" });
  }
});

/* ------------------------------------------------------------ step-up re-auth */

// Which second factor this account can use for sensitive operations.
app.get("/api/account/reauth/methods", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const pk = (db.prepare("SELECT COUNT(*) AS c FROM passkeys WHERE user_id = ?").get(user.id) as any).c as number;
  return {
    passkey: pk > 0,
    totp: Boolean(user.totp_enabled),
    password: true,
  };
});

// For passkey step-up: an authentication challenge bound to this user's keys.
app.post("/api/account/reauth/begin", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const origin = originOf(req);
  const creds = db.prepare("SELECT credential_id FROM passkeys WHERE user_id = ?").all(user.id) as PasskeyRow[];
  const options = await generateAuthenticationOptions({
    rpID: rpIdOf(origin),
    userVerification: "required",
    allowCredentials: creds.map((p) => ({ id: p.credential_id })),
  });
  authChallenges.set(options.challenge, { kind: "reauth", userId: user.id });
  setTimeout(() => authChallenges.delete(options.challenge), 5 * 60_000);
  return { options, origin, rpID: rpIdOf(origin) };
});

// Verify step-up: passkey response, TOTP code, or password. Returns a
// short-lived reauth token the client sends back via the X-Ae-Reauth header.
app.post("/api/account/reauth/verify", { preHandler: rateLimit({ name: "reauth", max: 20, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as { response?: any; totp?: string; password?: string };
  let ok = false;
  try {
    if (body.response?.id) {
      const row = db.prepare("SELECT * FROM passkeys WHERE credential_id = ?").get(body.response.id) as PasskeyRow | undefined;
      if (row && row.user_id === user.id) {
        const challenge = clientChallenge(body.response);
        const expected = authChallenges.get(challenge);
        if (expected?.kind !== "reauth" || expected.userId !== user.id) {
          return reply.status(401).send({ error: "expired verification — try again" });
        }
        const verification = await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: challenge,
          expectedOrigin: originOf(req),
          expectedRPID: rpIdOf(originOf(req)),
          credential: {
            id: row.credential_id,
            publicKey: new Uint8Array(Buffer.from(row.public_key, "base64")),
            counter: row.counter,
          },
          requireUserVerification: true,
        });
        ok = verification.verified;
        if (ok) {
          authChallenges.delete(challenge);
          db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?").run(verification.authenticationInfo.newCounter, now(), row.id);
        }
      }
    } else if (body.totp) {
      ok = Boolean(user.totp_enabled) && verifyTotp(user.totp_secret ?? "", String(body.totp));
      if (!ok) return reply.status(403).send({ error: "invalid authenticator code" });
    } else if (body.password) {
      ok = verifyPassword(String(body.password), user.password_hash);
      if (!ok) return reply.status(403).send({ error: "incorrect password" });
    }
  } catch (e) {
    return reply.status(400).send({ error: e instanceof Error ? e.message : "verification failed" });
  }
  if (!ok) return reply.status(403).send({ error: "verification failed" });
  const token = crypto.randomBytes(24).toString("hex");
  reauthTokens.set(token, { userId: user.id, exp: Date.now() + REAUTH_TTL });
  return { reauthToken: token, expiresIn: REAUTH_TTL };
});

/* ------------------------------------------------------------ active sessions */

app.get("/api/account/sessions", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const currentToken = req.cookies[COOKIE];
  const rows = db
    .prepare("SELECT token, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY expires_at DESC")
    .all(user.id, Date.now()) as Array<{ token: string; expires_at: number }>;
  return {
    sessions: rows.map((s) => ({
      id: s.token.slice(0, 8),
      tail: s.token.slice(-6),
      expiresAt: s.expires_at,
      current: s.token === currentToken,
    })),
  };
});

app.delete("/api/account/sessions/:id", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const idPart = String((req.params as any).id);
  if (idPart.length !== 8) return reply.status(400).send({ error: "bad session id" });
  const rows = db.prepare("SELECT token FROM sessions WHERE user_id = ? AND expires_at > ?").all(user.id, Date.now()) as Array<{ token: string }>;
  const victim = rows.find((s) => s.token.startsWith(idPart));
  if (!victim) return reply.status(404).send({ error: "session not found" });
  db.prepare("DELETE FROM sessions WHERE token = ?").run(victim.token);
  return { ok: true };
});

app.post("/api/account/sessions/revoke-others", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const currentToken = req.cookies[COOKIE];
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").run(user.id, currentToken ?? "");
  return { ok: true };
});

// ---------------------------------------------------------------- account self-service

// Update the signed-in user's profile (display name, bio, discord link).
app.patch("/api/account", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as Record<string, unknown>;

  const displayName = body.displayName === undefined ? user.display_name : String(body.displayName).slice(0, 48).trim();
  const bio = body.bio === undefined ? user.bio : String(body.bio).slice(0, 280).trim();
  if (displayName === "") return reply.status(400).send({ error: "Display name cannot be empty" });
  // Discord IDs must be a numeric snowflake (17-20 digits) or empty to unlink.
  const discordId =
    body.discordId === undefined ? (user.discord_id ?? "") : String(body.discordId).trim();
  if (discordId !== "" && !/^\d{17,20}$/.test(discordId)) {
    return reply.status(400).send({ error: "Discord ID must be a numeric snowflake (17-20 digits)" });
  }

  db.prepare("UPDATE users SET display_name = ?, bio = ?, discord_id = ? WHERE id = ?").run(
    displayName === "" ? null : displayName,
    bio === "" ? null : bio,
    discordId === "" ? null : discordId,
    user.id,
  );
  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as User;
  return { user: publicUser(fresh) };
});

/* ------------------------------------------------------------ image uploads */

/** Decode a data:image/* URL into bytes (png/jpeg/webp only — SVG is scriptable,
 *  so it's rejected). Returns null when invalid or over the size cap. */
function decodeImage(dataUrl: string, cap = 900 * 1024): { buf: Buffer; ext: string } | null {
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec((dataUrl || "").trim());
  if (!m) return null;
  const buf = Buffer.from(m[2], "base64");
  if (buf.length === 0 || buf.length > cap) return null;
  return { buf, ext: m[1] === "jpeg" ? "jpg" : m[1] };
}

// Public: the uploaded branding images, needed pre-login (login page shows logo).
app.get("/api/branding/image/:kind", async (req, reply) => {
  const kind = String((req.params as Record<string, string>).kind);
  if (kind !== "logo" && kind !== "favicon") return reply.code(404).send();
  reply.header("Cache-Control", "no-cache");
  const file = path.join(uploadsDir, `branding-${kind}`);
  if (!fs.existsSync(file)) return reply.code(404).send();
  return reply.type(kind === "logo" ? "image/png" : "image/x-icon").send(fs.createReadStream(file));
});

// Drag-and-drop upload (logo / favicon). Admin-only; the file lands on disk and
// the matching branding URL flips to the served version automatically.
app.post("/api/admin/branding/upload", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as { kind?: string; dataUrl?: string };
  const kind = body.kind === "favicon" ? "favicon" : body.kind === "logo" ? "logo" : null;
  if (!kind) return reply.status(400).send({ error: "kind must be logo or favicon" });
  const img = decodeImage(String(body.dataUrl ?? ""));
  if (!img) return reply.status(400).send({ error: "Image must be PNG, JPEG or WebP under 900 KB" });
  fs.writeFileSync(path.join(uploadsDir, `branding-${kind}`), img.buf);
  setBranding({ [kind === "logo" ? "logoUrl" : "faviconUrl"]: `/api/branding/image/${kind}?v=${Date.now()}` });
  const branding = getBranding();
  return { url: branding[kind === "logo" ? "logoUrl" : "faviconUrl"], branding };
});

// The signed-in user's own profile picture.
app.post("/api/account/avatar", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as { dataUrl?: string };
  const img = decodeImage(String(body.dataUrl ?? ""), 500 * 1024);
  if (!img) return reply.status(400).send({ error: "Image must be PNG, JPEG or WebP under 500 KB" });
  fs.writeFileSync(path.join(uploadsDir, `avatar-${user.id}`), img.buf);
  const url = `/api/account/avatar?v=${Date.now()}`;
  db.prepare("UPDATE users SET avatar_url = ? WHERE id = ?").run(url, user.id);
  return { avatarUrl: url };
});

app.get("/api/account/avatar", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  reply.header("Cache-Control", "no-cache");
  const file = path.join(uploadsDir, `avatar-${user.id}`);
  if (!fs.existsSync(file)) return reply.code(404).send();
  return reply.type("image/jpeg").send(fs.createReadStream(file));
});

app.delete("/api/account/avatar", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  fs.rmSync(path.join(uploadsDir, `avatar-${user.id}`), { force: true });
  db.prepare("UPDATE users SET avatar_url = NULL WHERE id = ?").run(user.id);
  return { ok: true };
});

// Change the signed-in user's password (requires the current password).
app.post("/api/account/password", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const next = String(body.newPassword ?? "");
  if (next.length < 6) return reply.status(400).send({ error: "New password must be at least 6 characters" });

  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) as User;
  const hasPasskey = (db.prepare("SELECT COUNT(*) AS c FROM passkeys WHERE user_id = ?").get(user.id) as any).c > 0;
  const needsStepUp = hasPasskey || Boolean(row.totp_enabled);

  if (needsStepUp) {
    // Accounts with a second factor must verify fresh (passkey or TOTP) —
    // the current password alone is no longer enough to rotate it.
    if (!reauthOk(req, row)) {
      return reply.status(403).send({ error: "Verify with your passkey or authenticator code to change your password", reauthRequired: true });
    }
  } else {
    const current = String(body.currentPassword ?? "");
    if (!current || !verifyPassword(current, row.password_hash)) {
      return reply.status(403).send({ error: "Current password is incorrect" });
    }
  }
  if (verifyPassword(next, row.password_hash)) {
    return reply.status(400).send({ error: "New password must differ from the current one" });
  }
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(next), user.id);
  return { ok: true };
});

/* ------------------------------------------------------------ API keys */

function apiKeyView(k: { id: string; name: string; hint: string; created_at: number; last_used_at: number | null }) {
  return {
    id: k.id,
    name: k.name,
    hint: k.hint,
    createdAt: k.created_at,
    lastUsedAt: k.last_used_at,
  };
}

app.get("/api/account/api-keys", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const rows = db
    .prepare("SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC")
    .all(user.id) as Array<{ id: string; name: string; hint: string; created_at: number; last_used_at: number | null }>;
  return { keys: rows.map(apiKeyView) };
});

app.post("/api/account/api-keys", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const name = String(((req.body ?? {}) as { name?: string }).name ?? "").trim().slice(0, 60);
  if (!name) return reply.status(400).send({ error: "name is required" });
  const count = (db.prepare("SELECT COUNT(*) AS c FROM api_keys WHERE user_id = ?").get(user.id) as { c: number }).c;
  if (count >= 25) return reply.status(400).send({ error: "too many API keys — delete one first" });
  const key = newApiKey();
  const keyId = id();
  db.prepare(
    "INSERT INTO api_keys (id, user_id, name, key_hash, hint, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(keyId, user.id, name, hashApiKey(key), `${key.slice(0, 7)}…${key.slice(-4)}`, now());
  logActivity(user, "user.api_key_create", name, {}, req.ip);
  const row = db.prepare("SELECT * FROM api_keys WHERE id = ?").get(keyId) as {
    id: string; name: string; hint: string; created_at: number; last_used_at: number | null;
  };
  // The plaintext key is shown exactly once.
  return reply.status(201).send({ key, apiKey: apiKeyView(row) });
});

app.delete("/api/account/api-keys/:kid", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const kid = String((req.params as any).kid);
  const row = db.prepare("SELECT * FROM api_keys WHERE id = ? AND user_id = ?").get(kid, user.id) as
    | { name: string }
    | undefined;
  if (!row) return reply.status(404).send({ error: "API key not found" });
  db.prepare("DELETE FROM api_keys WHERE id = ?").run(kid);
  logActivity(user, "user.api_key_delete", row.name, {}, req.ip);
  return { ok: true };
});

// ---------------------------------------------------------------- user servers

function serverView(
  s: Server,
  node: Node | null,
  status: string,
  owner: { id: string; displayName: string; email: string } | null = null,
  extra: { via?: "owner" | "subuser"; permissions?: string[] } = {},
) {
  const egg = s.egg_id
    ? (db.prepare("SELECT id, name, rcon_port FROM eggs WHERE id = ?").get(s.egg_id) as
        | { id: string; name: string; rcon_port: number | null }
        | undefined)
    : undefined;
  return {
    id: s.id,
    name: s.name,
    userId: s.user_id,
    owner,
    nodeId: s.node_id,
    node: node ? { id: node.id, name: node.name, host: node.host } : null,
    image: s.image,
    port: s.port,
    ports: JSON.parse(s.ports || "[]"),
    memoryMB: s.memory_mb,
    cpus: s.cpus,
    backupEveryHours: s.backup_every_hours,
    lastBackupAt: s.last_backup_at,
    suspended: Boolean(s.suspended),
    diskLimitMB: s.disk_limit_mb ?? 0,
    networkMode: s.network_mode || "",
    eggId: s.egg_id ?? null,
    eggName: egg?.name ?? null,
    rconPort: egg?.rcon_port ?? null,
    via: extra.via ?? "owner",
    permissions: extra.permissions,
    status,
  };
}

/** Owner (display name / email) lookup for views — admins need to see whose
 *  server they are managing. */
function ownerMap(): Map<string, { id: string; displayName: string; email: string }> {
  const rows = db.prepare("SELECT id, display_name, email FROM users").all() as Array<{ id: string; display_name: string | null; email: string }>;
  return new Map(rows.map((r) => [r.id, { id: r.id, displayName: r.display_name || r.email.split("@")[0], email: r.email }]));
}

/* ---------------------------------------------------------------- branding */

app.get("/healthz", async () => {
  return { ok: true, at: Date.now(), product: "aether-panel", core: "aether" };
});

app.get("/api/branding", async () => {
  return { branding: getBranding() };
});

app.patch("/api/admin/branding", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as Partial<Record<string, string>>;
  const branding = setBranding(body as never);
  return { branding };
});

/* ------------------------------------------------------------ panel security */

function securityView() {
  return {
    require2fa: require2fa(),
    smtpConfigured: smtpConfigured(),
    s3Configured: s3Enabled(),
    webhookConfigured: webhookEnabled(),
  };
}

app.get("/api/admin/security", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  return securityView();
});

app.patch("/api/admin/security", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const admin = (req as Authed).user;
  const body = (req.body ?? {}) as { require2fa?: boolean };
  if (typeof body.require2fa !== "boolean") {
    return reply.status(400).send({ error: "require2fa (boolean) is required" });
  }
  // Never lock the last admin out: turning the policy on needs a second factor
  // on the account that enables it.
  if (body.require2fa && !hasSecondFactor(admin.id)) {
    return reply.status(400).send({
      error: "Set up an authenticator app or passkey on your own account before enforcing 2FA for everyone",
      mfaSetupRequired: true,
    });
  }
  setSetting("require_2fa", String(body.require2fa));
  logActivity(admin, "admin.security_update", "require_2fa", { require2fa: body.require2fa }, req.ip);
  return securityView();
});

/* ------------------------------------------------------------ SMTP settings */

function smtpAdminView() {
  return {
    host: getSetting("smtp_host"),
    port: Number(getSetting("smtp_port")) || 587,
    secure: getSetting("smtp_secure") === "true",
    user: getSetting("smtp_user"),
    from: getSetting("smtp_from"),
    hasPassword: Boolean(getSetting("smtp_pass")),
    configured: smtpConfigured(),
  };
}

app.get("/api/admin/smtp", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  return smtpAdminView();
});

app.patch("/api/admin/smtp", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as {
    host?: string; port?: number; secure?: boolean; user?: string; pass?: string; from?: string;
  };
  const host = String(body.host ?? "").trim();
  if (!host) {
    for (const k of ["smtp_host", "smtp_port", "smtp_secure", "smtp_user", "smtp_pass", "smtp_from"]) {
      deleteSetting(k);
    }
    return smtpAdminView();
  }
  const port = Number(body.port) || 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return reply.status(400).send({ error: "SMTP port must be between 1 and 65535" });
  }
  setSetting("smtp_host", host);
  setSetting("smtp_port", String(port));
  setSetting("smtp_secure", String(Boolean(body.secure)));
  setSetting("smtp_user", String(body.user ?? "").trim());
  setSetting("smtp_from", String(body.from ?? "").trim());
  if (typeof body.pass === "string" && body.pass !== "") setSetting("smtp_pass", body.pass);
  logActivity((req as Authed).user, "admin.smtp_update", host, { port }, req.ip);
  return smtpAdminView();
});

app.post("/api/admin/smtp/test", { preHandler: rateLimit({ name: "smtp-test", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const admin = (req as Authed).user;
  if (!smtpConfigured()) return reply.status(400).send({ error: "Save SMTP settings first" });
  const to = String(((req.body ?? {}) as { to?: string }).to ?? admin.email).trim();
  if (!to) return reply.status(400).send({ error: "recipient is required" });
  const cfg = smtpConfig();
  try {
    await sendMail({
      to,
      subject: `${getBranding().panelName} SMTP test`,
      text: `This is a test message from your ${getBranding().panelName} panel.\n\nIf you can read this, password-reset email is working.`,
    });
    logActivity(admin, "admin.smtp_test", to, {}, req.ip);
    return { ok: true, to, server: cfg?.host ?? "" };
  } catch (e) {
    return reply.status(502).send({ error: e instanceof Error ? e.message : "SMTP test failed" });
  }
});

/* ------------------------------------------------------------ S3 settings */

function s3AdminView() {
  const cfg = s3Config();
  return {
    endpoint: getSetting("s3_endpoint"),
    region: getSetting("s3_region") || "us-east-1",
    bucket: getSetting("s3_bucket"),
    accessKey: getSetting("s3_access_key"),
    hasSecret: Boolean(getSetting("s3_secret_key")),
    prefix: (cfg?.prefix ?? getSetting("s3_prefix")) || "aether/",
    pathStyle: cfg?.pathStyle ?? getSetting("s3_path_style") !== "false",
    configured: Boolean(cfg),
  };
}

app.get("/api/admin/s3", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  return s3AdminView();
});

app.patch("/api/admin/s3", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as {
    endpoint?: string; region?: string; bucket?: string; accessKey?: string; secretKey?: string;
    prefix?: string; pathStyle?: boolean;
  };
  const bucket = String(body.bucket ?? "").trim();
  if (!bucket) {
    for (const k of ["s3_endpoint", "s3_region", "s3_bucket", "s3_access_key", "s3_secret_key", "s3_prefix", "s3_path_style"]) {
      deleteSetting(k);
    }
    return s3AdminView();
  }
  setSetting("s3_endpoint", String(body.endpoint ?? "").trim());
  setSetting("s3_region", String(body.region ?? "").trim() || "us-east-1");
  setSetting("s3_bucket", bucket);
  setSetting("s3_access_key", String(body.accessKey ?? "").trim());
  setSetting("s3_prefix", String(body.prefix ?? "").trim());
  setSetting("s3_path_style", String(body.pathStyle !== false));
  if (typeof body.secretKey === "string" && body.secretKey !== "") {
    setSetting("s3_secret_key", body.secretKey);
  }
  logActivity((req as Authed).user, "admin.s3_update", bucket, {}, req.ip);
  return s3AdminView();
});

app.post("/api/admin/s3/test", { preHandler: rateLimit({ name: "s3-test", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  if (!s3Enabled()) return reply.status(400).send({ error: "Save S3 credentials first" });
  try {
    const out = await s3Test();
    return { ok: true, ...out };
  } catch (e) {
    return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 test failed" });
  }
});

/* ------------------------------------------------------------ webhooks */

app.get("/api/admin/webhooks", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  return { ...webhookConfig(), heartbeat: heartbeatConfig() };
});

app.patch("/api/admin/webhooks", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as {
    url?: string; secret?: string; events?: string; heartbeatEnabled?: boolean; heartbeatMinutes?: number;
  };
  if (body.heartbeatEnabled !== undefined || body.heartbeatMinutes !== undefined) {
    saveHeartbeatConfig({
      enabled: body.heartbeatEnabled,
      minutes: body.heartbeatMinutes,
    });
  }
  const url = String(body.url ?? "").trim();
  if (!url) {
    deleteSetting("webhook_url");
    deleteSetting("webhook_secret");
    deleteSetting("webhook_events");
    return { ...webhookConfig(), heartbeat: heartbeatConfig() };
  }
  if (!/^https?:\/\//i.test(url)) return reply.status(400).send({ error: "Webhook URL must start with http:// or https://" });
  setSetting("webhook_url", url);
  const events = String(body.events ?? "").trim() || DEFAULT_EVENTS;
  setSetting("webhook_events", events.slice(0, 500));
  if (typeof body.secret === "string" && body.secret !== "") setSetting("webhook_secret", body.secret);
  logActivity((req as Authed).user, "admin.webhook_update", new URL(url).host, { events }, req.ip);
  return { ...webhookConfig(), heartbeat: heartbeatConfig() };
});

app.post("/api/admin/webhooks/test", { preHandler: rateLimit({ name: "webhook-test", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  try {
    return { ok: true, ...(await testWebhook()) };
  } catch (e) {
    return reply.status(502).send({ error: e instanceof Error ? e.message : "Webhook test failed" });
  }
});

app.post("/api/admin/webhooks/heartbeat", { preHandler: rateLimit({ name: "webhook-heartbeat", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  if (!webhookEnabled()) return reply.status(400).send({ error: "Save a webhook URL first" });
  try {
    await sendHeartbeat("online");
    logActivity((req as Authed).user, "admin.heartbeat_test", "webhook", {}, req.ip);
    return { ok: true };
  } catch (e) {
    return reply.status(502).send({ error: e instanceof Error ? e.message : "Heartbeat delivery failed" });
  }
});

/* ------------------------------------------------------------ panel database backups */

app.get("/api/admin/database-backup", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const dir = backupDir();
  const archives = fs.existsSync(dir)
    ? fs.readdirSync(dir)
        .filter((f) => /^aether-.*\.db$/.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(dir, f));
          return { name: f, sizeBytes: st.size, createdAt: st.mtimeMs };
        })
        .sort((a, b) => b.createdAt - a.createdAt)
    : [];
  return { ...dbBackupConfig(), archives };
});

app.patch("/api/admin/database-backup", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const cfg = saveDbBackupConfig({
    enabled: body.enabled === undefined ? undefined : Boolean(body.enabled),
    everyHours: body.everyHours === undefined ? undefined : Number(body.everyHours),
    keep: body.keep === undefined ? undefined : Number(body.keep),
    uploadToS3: body.uploadToS3 === undefined ? undefined : Boolean(body.uploadToS3),
  });
  logActivity((req as Authed).user, "admin.db_backup_update", "panel database", { enabled: cfg.enabled, everyHours: cfg.everyHours }, req.ip);
  return cfg;
});

app.post("/api/admin/database-backup/run", { preHandler: rateLimit({ name: "db-backup", max: 5, windowMs: 60_000 }) }, async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  try {
    const result = await backupDatabase();
    logActivity((req as Authed).user, "admin.db_backup", result.name, { sizeBytes: result.sizeBytes, uploaded: result.uploaded }, req.ip);
    return result;
  } catch (e) {
    return reply.status(502).send({ error: e instanceof Error ? e.message : "Database backup failed" });
  }
});

app.get("/api/servers", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  // Pterodactyl-style scope: admins get the whole fleet by default, and can
  // opt into just their own with ?scope=mine. Regular users see their own
  // servers plus every server they are a subuser on.
  const scope = String((req.query as Record<string, unknown> | undefined)?.scope ?? "all");
  const fleetView = user.role === "admin" && scope !== "mine";
  const list = db
    .prepare(`SELECT * FROM servers ${fleetView ? "" : "WHERE user_id = ?"}`)
    .all(...(fleetView ? [] : [user.id])) as Server[];
  const viaMap = new Map<string, { via: "owner" | "subuser"; permissions: string[] }>();
  if (!fleetView) {
    for (const s of list) viaMap.set(s.id, { via: "owner", permissions: [] });
    for (const [serverId, perms] of subuserServerIds(user.id)) {
      if (!viaMap.has(serverId)) {
        const row = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as Server | undefined;
        if (row) {
          list.push(row);
          viaMap.set(serverId, { via: "subuser", permissions: perms });
        }
      }
    }
  }
  const nodes = nodeMap();
  const owners = ownerMap();
  const st = await statuses(nodes, list);
  return {
    servers: list.map((s) =>
      serverView(
        s,
        nodes.get(s.node_id) ?? null,
        st.get(s.id) ?? "unknown",
        owners.get(s.user_id) ?? null,
        viaMap.get(s.id) ?? (fleetView ? {} : { via: "owner", permissions: [] }),
      ),
    ),
  };
});

app.get("/api/servers/:id", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as
    | Server
    | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) {
    return reply.status(403).send({ error: "not your server" });
  }
  const node = nodeMap().get(s.node_id) ?? null;
  const st = await statuses(new Map(node ? [[node.id, node]] : []), [s]);
  const owners = ownerMap();
  const view = serverView(s, node, st.get(s.id) ?? "unknown", owners.get(s.user_id) ?? null, {
    via: access.level === "admin" ? "owner" : (access.level as "owner" | "subuser"),
    permissions: access.level === "subuser" ? [...access.perms] : undefined,
  });
  view.userId = s.user_id;
  return { server: view };
});

app.post("/api/servers/:id/power", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as
    | Server
    | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!can(access, "power")) {
    return reply.status(403).send({ error: "not your server" });
  }
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  const action = ((req.body ?? {}) as any).action;
  if (!["start", "stop", "restart", "kill"].includes(action)) {
    return reply.status(400).send({ error: "invalid action" });
  }
  if (s.suspended && ["start", "restart"].includes(action)) {
    return reply.status(403).send({ error: "server is suspended — unsuspend it in the admin panel first" });
  }
  try {
    const res = await daemonFetch(node, `/v1/servers/${s.id}/power`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
    logActivity(user, "server.power", s.name, { action }, req.ip);
    return res.json();
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

// Relay live container stats from the owning node's daemon.
app.get("/api/servers/:id/stats", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as
    | Server
    | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!can(access, "console.view")) {
    return reply.status(403).send({ error: "not your server" });
  }
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetch(node, `/v1/servers/${s.id}/stats`, {}, 5_000);
    if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
    return res.json();
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

app.get("/api/servers/:id/disk", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  if (!can(accessFor(user, s), "files")) return reply.status(403).send({ error: "not your server" });
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetch(node, `/v1/servers/${s.id}/disk`, {}, 30_000);
    if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
    return res.json();
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

app.get("/api/servers/:id/sftp", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  if (!can(accessFor(user, s), "files")) return reply.status(403).send({ error: "not your server" });
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  const ttlMs = 24 * 60 * 60_000;
  return {
    host: databaseHost(node),
    port: Number(getSetting("sftp_port")) || 2022,
    username: s.id,
    password: signScopedToken(node.id, ["sftp"], { server: s.id, ttlMs }),
    expiresAt: Date.now() + ttlMs,
  };
});

app.post("/api/servers/:id/detect", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!can(access, "files")) return reply.status(403).send({ error: "not your server" });
  if (user.role !== "admin" && access.level === "subuser") {
    return reply.status(403).send({ error: "admin only" });
  }
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetch(node, `/v1/servers/${s.id}/detect`, {
      method: "POST",
      body: "{}",
    }, 5 * 60_000);
    const text = await res.text();
    if (!res.ok) return reply.status(res.status).send({ error: text.slice(0, 500) });
    logActivity(user, "server.detect", s.name, {}, req.ip);
    return { ok: true, result: JSON.parse(text) };
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

/* ------------------------------------------------------------ minecraft versions */

let mcVersionsCache: { at: number; versions: string[] } | null = null;

/** Proxy Mojang's version manifest so the wizard can offer every release. */
app.get("/api/minecraft/versions", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  if (mcVersionsCache && Date.now() - mcVersionsCache.at < 10 * 60_000) {
    return { versions: mcVersionsCache.versions };
  }
  try {
    const res = await fetch("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json", {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`manifest returned ${res.status}`);
    const data = (await res.json()) as { versions?: Array<{ id: string; type: string }> };
    const versions = (data.versions ?? [])
      .filter((v) => v.type === "release" || v.type === "snapshot")
      .map((v) => v.id);
    mcVersionsCache = { at: Date.now(), versions };
    return { versions };
  } catch (err: any) {
    return reply.status(502).send({ error: `could not load Minecraft versions: ${err.message}` });
  }
});

/* ------------------------------------------------------------ server startup & settings */

/** Owners and admins manage startup/settings; subusers are read-only elsewhere. */
function canManageServer(user: { role: string }, access: { level: string }): boolean {
  return user.role === "admin" || access.level === "owner";
}

function parseEnvObject(raw: unknown): Record<string, string> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) return null;
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return null;
    out[k] = String(v);
  }
  const json = JSON.stringify(out);
  if (json.length > 32 * 1024 || !/^[\x00-\x7F]*$/.test(json)) return null;
  return out;
}

app.get("/api/servers/:id/startup", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) return reply.status(403).send({ error: "not your server" });
  const egg = s.egg_id
    ? (db.prepare("SELECT id, name, startup, startup_detect FROM eggs WHERE id = ?").get(s.egg_id) as
        | { id: string; name: string; startup: string | null; startup_detect: string | null }
        | undefined)
    : undefined;
  let env: Record<string, string> = {};
  try { env = JSON.parse(s.env || "{}"); } catch { /* unreadable env */ }
  return {
    startup: {
      command: s.command ?? "",
      env,
      image: s.image,
      eggId: s.egg_id ?? null,
      eggName: egg?.name ?? null,
      eggStartup: egg?.startup ?? null,
      startupDetect: egg?.startup_detect ?? null,
      ports: JSON.parse(s.ports || "[]"),
      canEdit: canManageServer(user, access),
    },
  };
});

app.patch("/api/servers/:id/startup", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) return reply.status(403).send({ error: "not your server" });
  if (!canManageServer(user, access)) return reply.status(403).send({ error: "owner or admin only" });
  const body = (req.body ?? {}) as { command?: unknown; env?: unknown };
  let command = s.command ?? "";
  if (body.command !== undefined) {
    if (typeof body.command !== "string" || body.command.length > 1000) {
      return reply.status(400).send({ error: "invalid startup command" });
    }
    command = body.command.trim();
  }
  let env = s.env;
  if (body.env !== undefined) {
    const parsed = parseEnvObject(body.env);
    if (!parsed) return reply.status(400).send({ error: "invalid environment variables" });
    env = JSON.stringify(parsed);
  }
  db.prepare("UPDATE servers SET command = ?, env = ? WHERE id = ?").run(command, env, s.id);
  const updated = db.prepare("SELECT * FROM servers WHERE id = ?").get(s.id) as Server;
  const node = nodeMap().get(s.node_id);
  if (node) {
    try {
      await daemonFetch(node, "/v1/servers", { method: "POST", body: JSON.stringify(specFromServer(updated)) });
    } catch { /* best effort; the next power action re-pushes */ }
  }
  logActivity(user, "server.startup", s.name, { command }, req.ip);
  return { ok: true, startup: { command, env: JSON.parse(env || "{}") } };
});

app.patch("/api/servers/:id", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) return reply.status(403).send({ error: "not your server" });
  if (!canManageServer(user, access)) return reply.status(403).send({ error: "owner or admin only" });
  const body = (req.body ?? {}) as { name?: unknown };
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 64) return reply.status(400).send({ error: "invalid name" });
    if (/[\\/]/.test(name)) return reply.status(400).send({ error: "server names cannot contain slashes" });
    db.prepare("UPDATE servers SET name = ? WHERE id = ?").run(name, s.id);
    logActivity(user, "server.rename", s.name, { name }, req.ip);
  }
  const updated = db.prepare("SELECT * FROM servers WHERE id = ?").get(s.id) as Server;
  const node = nodeMap().get(s.node_id);
  const st = node ? await statuses(new Map([[node.id, node]]), [updated]) : new Map<string, string>();
  return { server: serverView(updated, node ?? null, st.get(s.id) ?? "unknown") };
});

app.post("/api/servers/:id/reinstall", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) return reply.status(403).send({ error: "not your server" });
  if (!canManageServer(user, access)) return reply.status(403).send({ error: "owner or admin only" });
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetchLong(node, `/v1/servers/${s.id}/reinstall`, { method: "POST", body: "{}" }, 30 * 60_000);
    const text = await res.text();
    if (!res.ok) return reply.status(res.status).send({ error: text.slice(0, 500) });
    logActivity(user, "server.reinstall", s.name, {}, req.ip);
    return { ok: true, result: JSON.parse(text) };
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

app.get("/api/servers/:id/activity", async (req, reply) => {
  if (!requireAuth(req as Authed, reply)) return;
  const user = (req as Authed).user;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const access = accessFor(user, s);
  if (!access.allowed) return reply.status(403).send({ error: "not your server" });
  const rows = db
    .prepare("SELECT id, user_email, action, detail, ip, created_at FROM activity WHERE target = ? AND action LIKE 'server.%' ORDER BY created_at DESC LIMIT 50")
    .all(s.name) as Array<{ id: number; user_email: string; action: string; detail: string; ip: string; created_at: number }>;
  return { activity: rows };
});

/* ------------------------------------------------------------ server databases */

interface DatabaseRow {
  id: string;
  server_id: string;
  type: string;
  name: string;
  username: string;
  password_enc: string;
  host: string;
  port: number;
  engine_container: string;
  engine_host: string;
  engine_port: number;
  created_at: number;
}

function databaseView(row: DatabaseRow) {
  let password = "";
  try { password = decryptSecret(row.password_enc); } catch { /* unreadable secret */ }
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    username: row.username,
    password,
    host: row.host,
    port: row.port,
    engineContainer: row.engine_container || "",
    engineHost: row.engine_host || "",
    enginePort: row.engine_port || 0,
    createdAt: row.created_at,
  };
}

function databaseGuard(req: FastifyRequest, reply: any): { server: Server; node: Node; user: User } | null {
  if (!requireAuth(req as Authed, reply)) return null;
  const user = (req as Authed).user;
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get((req.params as any).id) as Server | undefined;
  if (!server) { reply.status(404).send({ error: "not found" }); return null; }
  if (!can(accessFor(user, server), "databases")) { reply.status(403).send({ error: "not your server" }); return null; }
  const node = nodeMap().get(server.node_id);
  if (!node) { reply.status(502).send({ error: "server's node is missing" }); return null; }
  return { server, node, user };
}

function databaseHost(node: Node): string {
  if (/^https?:\/\//i.test(node.host)) {
    try { return new URL(node.host).hostname; } catch { /* fall through */ }
  }
  return node.host.split(":")[0];
}

app.get("/api/servers/:id/databases", async (req, reply) => {
  const g = databaseGuard(req, reply);
  if (!g) return;
  const rows = db
    .prepare("SELECT * FROM server_databases WHERE server_id = ? ORDER BY created_at DESC")
    .all(g.server.id) as DatabaseRow[];
  return { databases: rows.map(databaseView) };
});

app.post("/api/servers/:id/databases", async (req, reply) => {
  const g = databaseGuard(req, reply);
  if (!g) return;
  const body = (req.body ?? {}) as {
    type?: string; name?: string; username?: string;
    engineContainer?: string; engineHost?: string; enginePort?: number;
  };
  const type = body.type === "redis" ? "redis" : body.type === "mysql" ? "mysql" : "";
  if (!type) return reply.status(400).send({ error: "type must be mysql or redis" });
  const name = String(body.name ?? "").trim();
  if (!/^[A-Za-z0-9_]{1,48}$/.test(name)) return reply.status(400).send({ error: "name must be 1-48 letters, digits or underscores" });
  const username = String(body.username ?? "").trim() || `aether_${crypto.randomBytes(4).toString("hex")}`;
  if (!/^[A-Za-z0-9_]{1,48}$/.test(username)) return reply.status(400).send({ error: "invalid username" });
  if (db.prepare("SELECT id FROM server_databases WHERE server_id = ? AND name = ?").get(g.server.id, name)) {
    return reply.status(409).send({ error: "a database with this name already exists" });
  }
  const password = crypto.randomBytes(12).toString("hex");
  const row: DatabaseRow = {
    id: id(),
    server_id: g.server.id,
    type,
    name,
    username,
    password_enc: encryptSecret(password),
    host: databaseHost(g.node),
    port: Number(body.enginePort) || (type === "mysql" ? 3306 : 6379),
    engine_container: String(body.engineContainer ?? "").trim().slice(0, 120),
    engine_host: String(body.engineHost ?? "").trim().slice(0, 200),
    engine_port: Number(body.enginePort) || 0,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO server_databases (id, server_id, type, name, username, password_enc, host, port, created_at, engine_container, engine_host, engine_port)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.server_id, row.type, row.name, row.username, row.password_enc, row.host, row.port, row.created_at,
    row.engine_container, row.engine_host, row.engine_port);

  let warning: string | null = null;
  try {
    const res = await daemonFetch(g.node, `/v1/servers/${g.server.id}/databases`, {
      method: "POST",
      body: JSON.stringify({ type, name, username, password, action: "create", container: row.engine_container }),
    }, 120_000);
    if (!res.ok) warning = (await res.text()).slice(0, 300);
  } catch (err: any) {
    warning = `node unreachable: ${err.message}`;
  }
  logActivity(g.user, "database.create", g.server.name, { type, name, provisionWarning: warning ?? undefined }, req.ip);
  return reply.status(201).send({
    database: databaseView(row),
    warning: warning ? `Credentials saved, but the engine could not be updated: ${warning}` : null,
  });
});

app.delete("/api/servers/:id/databases/:dbid", async (req, reply) => {
  const g = databaseGuard(req, reply);
  if (!g) return;
  const dbid = String((req.params as any).dbid);
  const row = db.prepare("SELECT * FROM server_databases WHERE id = ? AND server_id = ?").get(dbid, g.server.id) as DatabaseRow | undefined;
  if (!row) return reply.status(404).send({ error: "database not found" });
  let warning: string | null = null;
  try {
    const res = await daemonFetch(g.node, `/v1/servers/${g.server.id}/databases`, {
      method: "POST",
      body: JSON.stringify({ type: row.type, name: row.name, username: row.username, action: "delete", container: row.engine_container }),
    }, 120_000);
    if (!res.ok) warning = (await res.text()).slice(0, 300);
  } catch (err: any) {
    warning = `node unreachable: ${err.message}`;
  }
  db.prepare("DELETE FROM server_databases WHERE id = ?").run(dbid);
  logActivity(g.user, "database.delete", g.server.name, { name: row.name, provisionWarning: warning ?? undefined }, req.ip);
  return { deleted: dbid, warning };
});

// ---------------------------------------------------------------- admin CRUD

function nodeMap(): Map<string, Node> {
  const rows = db.prepare("SELECT * FROM nodes").all() as Node[];
  return new Map(rows.map((n) => [n.id, n]));
}

// Per-node daemon reachability + health summary for admin node cards.
app.get("/api/admin/nodes/status", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const rows = allNodeRows().map(nodeFromRow);
  const counts = new Map(
    (db
      .prepare("SELECT node_id, COUNT(*) AS c FROM servers GROUP BY node_id")
      .all() as Array<{ node_id: string; c: number }>).map((r) => [r.node_id, r.c]),
  );
  const nodes = await Promise.all(
    rows.map(async (n) => {
      const base = {
        id: n.id,
        name: n.name,
        host: n.host,
        daemonPort: n.daemon_port,
        tokenHint: n.token_hint ?? "",
        serverCount: counts.get(n.id) ?? 0,
      };
      try {
        const res = await daemonFetch(n, "/healthz", {}, 3_000);
        return res.ok ? { ...base, online: true, version: await res.text() } : { ...base, online: false, version: null };
      } catch {
        return { ...base, online: false, version: null };
      }
    }),
  );
  return { nodes };
});

app.get("/api/admin/users", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const rows = db.prepare("SELECT * FROM users ORDER BY created_at").all() as User[];
  return {
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      role: u.role,
      created_at: u.created_at,
    })),
  };
});

app.post("/api/admin/users", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as any;
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!email || !body.password) return reply.status(400).send({ error: "email and password required" });
  if (db.prepare("SELECT id FROM users WHERE email = ?").get(email))
    return reply.status(409).send({ error: "email already registered" });
  const user: User = {
    id: id(),
    email,
    password_hash: hashPassword(String(body.password)),
    role: body.role === "admin" ? "admin" : "user",
    created_at: now(),
  };
  db.prepare(
    "INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(user.id, user.email, user.password_hash, user.role, user.created_at);
  logActivity((req as Authed).user, "user.create", user.email, { role: user.role }, req.ip);
  return { user: publicUser(user) };
});

app.patch("/api/admin/users/:uid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const uid = (req.params as any).uid;
  const body = (req.body ?? {}) as any;
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(uid) as User | undefined;
  if (!user) return reply.status(404).send({ error: "not found" });
  if (body.role) {
    if (!["admin", "user"].includes(body.role)) return reply.status(400).send({ error: "bad role" });
    db.prepare("UPDATE users SET role = ? WHERE id = ?").run(body.role, uid);
  }
  if (body.password) {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
      hashPassword(String(body.password)),
      uid,
    );
  }
  if (body.email) {
    db.prepare("UPDATE users SET email = ? WHERE id = ?").run(
      String(body.email).trim().toLowerCase(),
      uid,
    );
  }
  logActivity((req as Authed).user, "user.update", user.email, {
    role: body.role ?? undefined,
    passwordReset: Boolean(body.password),
    emailChange: body.email ?? undefined,
  }, req.ip);
  return { user: { ...publicUser({ ...user, role: body.role ?? user.role }), email: body.email ?? user.email } };
});

app.delete("/api/admin/users/:uid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const uid = (req.params as any).uid;
  if (uid === (req as Authed).user.id)
    return reply.status(400).send({ error: "cannot delete yourself" });
  const victim = db.prepare("SELECT email FROM users WHERE id = ?").get(uid) as { email: string } | undefined;
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(uid);
  db.prepare("DELETE FROM users WHERE id = ?").run(uid);
  logActivity((req as Authed).user, "user.delete", victim?.email ?? uid, {}, req.ip);
  return { deleted: uid };
});

app.get("/api/admin/nodes", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  // Tokens stay encrypted at rest; the API only ever exposes a masked hint.
  const nodes = allNodeRows().map(nodeFromRow).map((n) => ({
    id: n.id,
    name: n.name,
    host: n.host,
    daemon_port: n.daemon_port,
    token: "",
    token_hint: n.token_hint ?? "••••",
    hasToken: Boolean(n.token),
    heartbeatEnabled: n.heartbeat_enabled !== 0,
    created_at: n.created_at,
  }));
  return { nodes };
});

app.post("/api/admin/nodes", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = (req.body ?? {}) as any;
  const name = String(body.name ?? "").trim();
  const host = String(body.host ?? "").trim();
  if (!name || !host) return reply.status(400).send({ error: "name and host are required" });
  // Auto-generate a strong shared token when the admin does not supply one.
  const token = String(body.token ?? "").trim() || crypto.randomBytes(24).toString("hex");
  const node: Node = {
    id: id(),
    name,
    host,
    daemon_port: Number(body.daemonPort) || 8080,
    token,
    heartbeat_enabled: body.heartbeatEnabled === false ? 0 : 1,
    created_at: now(),
  };
  db.prepare("INSERT INTO nodes (id, name, host, daemon_port, token_enc, token_hint, token, created_at, heartbeat_enabled) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)").run(
    node.id,
    node.name,
    node.host,
    node.daemon_port,
    encryptNodeToken(token),
    maskToken(token),
    node.created_at,
    node.heartbeat_enabled,
  );
  logActivity((req as Authed).user, "node.create", name, { host, daemonPort: node.daemon_port }, req.ip);
  // Plaintext token is returned exactly once, at creation time.
  return { node: { ...node, token_hint: maskToken(token) } };
});

app.patch("/api/admin/nodes/:nid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const nid = (req.params as any).nid;
  const row = db.prepare("SELECT * FROM nodes WHERE id = ?").get(nid) as Record<string, unknown> | undefined;
  if (!row) return reply.status(404).send({ error: "not found" });
  const node = nodeFromRow(row as never);
  const body = (req.body ?? {}) as any;
  const upd = {
    name: body.name ? String(body.name).trim() : node.name,
    host: body.host ? String(body.host).trim() : node.host,
    daemon_port: Number(body.daemonPort) || node.daemon_port,
    heartbeat_enabled: body.heartbeatEnabled === undefined
      ? (node.heartbeat_enabled ?? 1)
      : (body.heartbeatEnabled ? 1 : 0),
  };
  let tokenHint = node.token_hint ?? "••••";
  if (body.token) {
    const newToken = String(body.token).trim();
    db.prepare("UPDATE nodes SET token_enc = ?, token_hint = ? WHERE id = ?").run(
      encryptNodeToken(newToken),
      maskToken(newToken),
      nid,
    );
    tokenHint = maskToken(newToken);
  }
  db.prepare(
    "UPDATE nodes SET name = ?, host = ?, daemon_port = ?, heartbeat_enabled = ? WHERE id = ?",
  ).run(upd.name, upd.host, upd.daemon_port, upd.heartbeat_enabled, nid);
  logActivity((req as Authed).user, "node.update", upd.name, { host: upd.host, tokenRotated: Boolean(body.token), heartbeatEnabled: Boolean(upd.heartbeat_enabled) }, req.ip);
  return { node: { id: nid, ...upd, token: "", token_hint: tokenHint } };
});

app.delete("/api/admin/nodes/:nid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const nid = (req.params as any).nid;
  const count = (db.prepare("SELECT COUNT(*) AS c FROM servers WHERE node_id = ?").get(nid) as any)
    .c as number;
  if (count > 0) return reply.status(400).send({ error: "node still has servers" });
  const node = db.prepare("SELECT name FROM nodes WHERE id = ?").get(nid) as { name: string } | undefined;
  db.prepare("DELETE FROM nodes WHERE id = ?").run(nid);
  logActivity((req as Authed).user, "node.delete", node?.name ?? nid, {}, req.ip);
  return { deleted: nid };
});

// Shared egg/nest read + field parsing for the admin CRUD routes.
function eggView(e: Egg) {
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    image: e.image,
    ports: JSON.parse(e.ports || "[]"),
    env: JSON.parse(e.env || "{}"),
    memoryMB: e.memory_mb,
    cpus: e.cpus,
    sort: e.sort,
    nestId: e.nest_id ?? "",
    startup: e.startup ?? "",
    rconPort: e.rcon_port ?? null,
    installImage: e.install_image ?? "",
    installScript: e.install_script ?? "",
    startupDetect: e.startup_detect ?? "",
    networkMode: e.network_mode ?? "",
    nestName: e.nest_id
      ? (db.prepare("SELECT name FROM nests WHERE id = ?").get(e.nest_id) as Nest | undefined)?.name ?? e.nest_id
      : null,
  };
}

function safeEggFields(body: any) {
  const portsValue = body.ports ?? "[]";
  let ports: Array<{ port: number; protocol: string }>;
  try {
    const parsed = Array.isArray(portsValue) ? portsValue.filter(validPort) : JSON.parse(String(portsValue));
    if (!Array.isArray(parsed)) return null;
    ports = parsed;
  } catch {
    return null;
  }
  let env = typeof body.env === "string" ? body.env : JSON.stringify(body.env ?? {});
  env = env.trim() || "{}";
  if (!/^[\x00-\x7F]*$/.test(env) || !safeJSON(env)) return null;
  const memoryMB = Number(body.memoryMB);
  const cpus = Number(body.cpus);
  const sort = Number(body.sort ?? 100);
  const rconPort = body.rconPort == null || body.rconPort === "" ? null : Math.round(Number(body.rconPort));
  return {
    name: String(body.name ?? "").trim(),
    description: String(body.description ?? "").slice(0, 400),
    image: String(body.image ?? "").trim(),
    ports: JSON.stringify(ports),
    env,
    memory_mb: Number.isFinite(memoryMB) && memoryMB > 0 ? Math.round(memoryMB) : 2048,
    cpus: Number.isFinite(cpus) && cpus > 0 ? cpus : 1,
    sort: Number.isFinite(sort) ? Math.round(sort) : 100,
    nest_id: String(body.nestId ?? "game-servers"),
    startup: body.startup == null ? null : String(body.startup).slice(0, 500) || null,
    rcon_port: rconPort != null && Number.isFinite(rconPort) && validPort(rconPort) ? rconPort : null,
    install_image: body.installImage == null ? null : String(body.installImage).trim().slice(0, 300) || null,
    install_script: body.installScript == null ? null : String(body.installScript).slice(0, 2000) || null,
    startup_detect: body.startupDetect == null ? null : String(body.startupDetect).slice(0, 2000) || null,
    network_mode: String(body.networkMode ?? "").trim().slice(0, 100),
  };
}

app.get("/api/admin/eggs", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const eggs = db.prepare("SELECT * FROM eggs ORDER BY sort, name").all() as Egg[];
  return { eggs: eggs.map(eggView) };
});

app.post("/api/admin/eggs", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const fields = safeEggFields(req.body ?? {});
  if (!fields || !fields.name || !fields.image) {
    return reply.status(400).send({ error: "name and image are required" });
  }
  const nest = db.prepare("SELECT id FROM nests WHERE id = ?").get(fields.nest_id);
  if (!nest) return reply.status(400).send({ error: "unknown nest" });
  if (db.prepare("SELECT id FROM eggs WHERE name = ?").get(fields.name)) {
    return reply.status(400).send({ error: "an egg with this name already exists" });
  }
  const eid = id();
  db.prepare(
    `INSERT INTO eggs (id, name, description, image, ports, env, memory_mb, cpus, sort, nest_id, startup, rcon_port, install_image, install_script, startup_detect, network_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(eid, fields.name, fields.description, fields.image, fields.ports, fields.env, fields.memory_mb, fields.cpus, fields.sort, fields.nest_id, fields.startup, fields.rcon_port, fields.install_image, fields.install_script, fields.startup_detect, fields.network_mode);
  logActivity((req as Authed).user, "egg.create", fields.name, { image: fields.image }, req.ip);
  return reply.status(201).send({ egg: eggView(db.prepare("SELECT * FROM eggs WHERE id = ?").get(eid) as Egg) });
});

app.patch("/api/admin/eggs/:eid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const eid = (req.params as any).eid;
  const egg = db.prepare("SELECT * FROM eggs WHERE id = ?").get(eid) as Egg | undefined;
  if (!egg) return reply.status(404).send({ error: "not found" });
  const body = { ...((req.body as any) ?? {}) };
  body.name ??= egg.name;
  const fields = safeEggFields(body);
  if (!fields || !fields.name || !fields.image) {
    return reply.status(400).send({ error: "invalid egg fields" });
  }
  const dupe = db.prepare("SELECT id FROM eggs WHERE name = ? AND id != ?").get(fields.name, eid);
  if (dupe) return reply.status(400).send({ error: "an egg with this name already exists" });
  if (fields.nest_id && fields.nest_id !== (egg.nest_id ?? "")) {
    const nest = db.prepare("SELECT id FROM nests WHERE id = ?").get(fields.nest_id);
    if (!nest) return reply.status(400).send({ error: "unknown nest" });
  }
  db.prepare(
    `UPDATE eggs SET name = ?, description = ?, image = ?, ports = ?, env = ?,
     memory_mb = ?, cpus = ?, sort = ?, nest_id = ?, startup = ?, rcon_port = ?,
     install_image = ?, install_script = ?, startup_detect = ?, network_mode = ? WHERE id = ?`,
  ).run(fields.name, fields.description, fields.image, fields.ports, fields.env, fields.memory_mb, fields.cpus, fields.sort, fields.nest_id, fields.startup, fields.rcon_port, fields.install_image, fields.install_script, fields.startup_detect, fields.network_mode, eid);
  logActivity((req as Authed).user, "egg.update", fields.name, { image: fields.image }, req.ip);
  return { egg: eggView(db.prepare("SELECT * FROM eggs WHERE id = ?").get(eid) as Egg) };
});

app.delete("/api/admin/eggs/:eid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const eid = (req.params as any).eid;
  const egg = db.prepare("SELECT * FROM eggs WHERE id = ?").get(eid) as Egg | undefined;
  if (!egg) return reply.status(404).send({ error: "not found" });
  db.prepare("DELETE FROM eggs WHERE id = ?").run(eid);
  logActivity((req as Authed).user, "egg.delete", egg.name, {}, req.ip);
  return { deleted: eid };
});

// ---------------------------------------------------------------- nests

app.get("/api/admin/nests", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const nests = db
    .prepare(
      `SELECT n.*, (SELECT COUNT(*) FROM eggs e WHERE e.nest_id = n.id) AS eggCount
       FROM nests n ORDER BY n.sort, n.name`,
    )
    .all() as Array<Nest & { eggCount: number }>;
  return { nests: nests.map((n) => ({ id: n.id, name: n.name, sort: n.sort, eggCount: n.eggCount })) };
});

app.post("/api/admin/nests", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const name = String((req.body as any)?.name ?? "").trim();
  if (!name) return reply.status(400).send({ error: "name is required" });
  if (db.prepare("SELECT id FROM nests WHERE name = ?").get(name)) {
    return reply.status(400).send({ error: "a nest with this name already exists" });
  }
  const nid = id();
  db.prepare("INSERT INTO nests (id, name, sort) VALUES (?, ?, ?)").run(nid, name, 100);
  return reply.status(201).send({ nest: { id: nid, name, sort: 100 } });
});

app.patch("/api/admin/nests/:nid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const nid = (req.params as any).nid;
  const nest = db.prepare("SELECT * FROM nests WHERE id = ?").get(nid) as Nest | undefined;
  if (!nest) return reply.status(404).send({ error: "not found" });
  const name = String((req.body as any)?.name ?? nest.name).trim();
  if (!name) return reply.status(400).send({ error: "name is required" });
  if (db.prepare("SELECT id FROM nests WHERE name = ? AND id != ?").get(name, nid)) {
    return reply.status(400).send({ error: "a nest with this name already exists" });
  }
  db.prepare("UPDATE nests SET name = ? WHERE id = ?").run(name, nid);
  return { nest: { id: nid, name } };
});

app.delete("/api/admin/nests/:nid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const nid = (req.params as any).nid;
  const count = db.prepare("SELECT COUNT(*) AS c FROM eggs WHERE nest_id = ?").get(nid) as any;
  if (count.c > 0) return reply.status(400).send({ error: "nest still has eggs" });
  db.prepare("DELETE FROM nests WHERE id = ?").run(nid);
  return { deleted: nid };
});

// Validate optional fields shared by create/patch server.
function parseServerFields(body: any) {
  const env: string = typeof body.env === "string" ? body.env : JSON.stringify(body.env ?? {});
  if (!/^[\x00-\x7F]*$/.test(env) || (env && !safeJSON(env))) return null;
  let ports = "[]";
  let portsValue = body.ports ?? "[]";
  try {
    const parsed = Array.isArray(portsValue) ? portsValue.filter(validPort) : JSON.parse(portsValue);
    ports = JSON.stringify(parsed);
  } catch {
    return null;
  }
  return {
    name: String(body.name ?? "").trim().replace(/[\\/]+/g, "-"),
    user_id: String(body.userId ?? ""),
    node_id: String(body.nodeId ?? ""),
    image: String(body.image ?? "").trim(),
    env,
    ports,
    port: body.port == null ? null : Number(body.port),
    memory_mb: body.memoryMB == null ? null : Math.round(Number(body.memoryMB)),
    cpus: body.cpus == null ? null : Number(body.cpus),
    command: body.command ? String(body.command) : null,
    backup_every_hours: Math.max(0, Math.round(Number(body.backupEveryHours ?? 0))) || 0,
    disk_limit_mb: Math.max(0, Math.round(Number(body.diskLimitMB ?? body.disk_limit_mb ?? 0))) || 0,
    network_mode: String(body.networkMode ?? body.network_mode ?? "").trim().slice(0, 100),
    egg_id: body.eggId === undefined ? (body.egg_id ?? null) : body.eggId || null,
  };
}

function validPort(p: any) {
  return p && Number.isInteger(Number(p.port)) && Number(p.port) > 0 && Number(p.port) <= 65535 &&
    ["tcp", "udp"].includes(String(p.protocol));
}

function safeJSON(s: string) {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

app.get("/api/admin/servers", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const list = db.prepare("SELECT * FROM servers ORDER BY created_at").all() as Server[];
  const nodes = nodeMap();
  const owners = ownerMap();
  const st = await statuses(nodes, list);
  return {
    servers: list.map((s) => serverView(s, nodes.get(s.node_id) ?? null, st.get(s.id) ?? "unknown", owners.get(s.user_id) ?? null)),
  };
});

app.post("/api/admin/servers", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const body = { ...((req.body as any) ?? {}) };

  // Egg presets fill in image/env/ports/cpu/memory defaults — plus a startup
  // command when the egg defines one (e.g. Node/Python app hosts).
  if (body.eggId && body.eggId !== CUSTOM_EGG_ID) {
    const egg = db.prepare("SELECT * FROM eggs WHERE id = ?").get(String(body.eggId)) as
      | Egg
      | undefined;
    if (!egg) return reply.status(400).send({ error: "unknown egg" });
    const eggEnv = JSON.parse(egg.env || "{}");
    const userEnv = typeof body.env === "object" && body.env ? body.env : {};
    if (!body.image) body.image = egg.image;
    if (!body.ports || (Array.isArray(body.ports) && body.ports.length === 0)) {
      body.ports = JSON.parse(egg.ports || "[]");
    }
    if (body.memoryMB == null) body.memoryMB = egg.memory_mb;
    if (body.cpus == null) body.cpus = egg.cpus;
    if (!body.command && egg.startup) body.command = egg.startup;
    if (body.installImage === undefined && egg.install_image) body.installImage = egg.install_image;
    if (body.installScript === undefined && egg.install_script) body.installScript = egg.install_script;
    if (body.startupDetect === undefined && egg.startup_detect) body.startupDetect = egg.startup_detect;
    if (body.networkMode === undefined && egg.network_mode) body.networkMode = egg.network_mode;
    body.env = { ...eggEnv, ...userEnv };
    body.egg_id = egg.id;
  }

  const fields = parseServerFields(body);
  if (!fields) return reply.status(400).send({ error: "invalid server fields" });
  if (!fields.name || !fields.image || !fields.user_id || !fields.node_id) {
    return reply
      .status(400)
      .send({ error: "name, userId, nodeId and image are required" });
  }
  const user = db.prepare("SELECT id FROM users WHERE id = ?").get(fields.user_id);
  const node = db.prepare("SELECT * FROM nodes WHERE id = ?").get(fields.node_id) as Node | undefined;
  if (!user) return reply.status(400).send({ error: "unknown user" });
  if (!node) return reply.status(400).send({ error: "unknown node" });

  const server: Server = {
    id: id(),
    created_at: now(),
    last_backup_at: null,
    ...fields,
  } as unknown as Server;

  // Optional allocation: claim it and make it the server's primary port.
  let allocationWarning: string | null = null;
  const allocationId = String(body.allocationId ?? "");
  if (allocationId) {
    const alloc = db.prepare("SELECT * FROM allocations WHERE id = ?").get(allocationId) as
      | { node_id: string; port: number; protocol: string; server_id: string | null }
      | undefined;
    if (!alloc) return reply.status(400).send({ error: "unknown allocation" });
    if (alloc.server_id) return reply.status(400).send({ error: "allocation already assigned" });
    if (alloc.node_id !== fields.node_id) {
      return reply.status(400).send({ error: "allocation belongs to a different node" });
    }
    server.port = alloc.port;
    server.ports = JSON.stringify([{ port: alloc.port, protocol: alloc.protocol }]);
  }

  db.prepare(
    `INSERT INTO servers (id, name, user_id, node_id, image, env, ports, port, memory_mb, cpus, command, created_at, backup_every_hours, last_backup_at, egg_id, suspended, disk_limit_mb, network_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    server.id,
    server.name,
    server.user_id,
    server.node_id,
    server.image,
    server.env,
    server.ports,
    server.port,
    server.memory_mb,
    server.cpus,
    server.command,
    server.created_at,
    server.backup_every_hours,
    null,
    server.egg_id ?? null,
    0,
    server.disk_limit_mb ?? 0,
    server.network_mode ?? "",
  );

  if (allocationId) {
    db.prepare("UPDATE allocations SET server_id = ? WHERE id = ?").run(server.id, allocationId);
  }

  logActivity((req as Authed).user, "server.create", server.name, {
    image: server.image,
    eggId: server.egg_id ?? undefined,
    allocationId: allocationId || undefined,
    userId: server.user_id,
    nodeId: server.node_id,
  }, req.ip);

  // Register with the daemon so the container is created (and image pulled).
  try {
    const res = await daemonFetch(node, "/v1/servers", {
      method: "POST",
      body: JSON.stringify(specFromServer(server)),
    });
    if (!res.ok) {
      const text = await res.text();
      return reply
        .status(200)
        .send({ server: serverView(server, node, "created"), warning: `node rejected registration: ${text}` });
    }
  } catch (err: any) {
    allocationWarning = `node unreachable, server will be pushed on next power action: ${err.message}`;
    return reply.status(200).send({
      server: serverView(server, node, "created"),
      warning: allocationWarning,
    });
  }
  return { server: serverView(server, node, "created") };
});

app.patch("/api/admin/servers/:sid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = (req.params as any).sid;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const patch = parseServerFields({ ...s, ...(req.body ?? {}) });
  if (!patch) return reply.status(400).send({ error: "invalid server fields" });
  const body = (req.body ?? {}) as any;
  const suspendedPatch = body.suspended === undefined ? (s.suspended ?? 0) : (body.suspended ? 1 : 0);
  db.prepare(
    `UPDATE servers SET name = ?, user_id = ?, node_id = ?, image = ?, env = ?, ports = ?,
     port = ?, memory_mb = ?, cpus = ?, command = ?, backup_every_hours = ?, egg_id = ?,
     suspended = ?, disk_limit_mb = ?, network_mode = ? WHERE id = ?`,
  ).run(
    patch.name,
    patch.user_id,
    patch.node_id,
    patch.image,
    patch.env,
    patch.ports,
    patch.port,
    patch.memory_mb,
    patch.cpus,
    patch.command,
    patch.backup_every_hours,
    patch.egg_id ?? null,
    suspendedPatch,
    patch.disk_limit_mb,
    patch.network_mode ?? "",
    sid,
  );
  // Push new spec to the (possibly new) node; container recreation is handled by the daemon.
  const node = nodeMap().get(patch.node_id);
  if (node) {
    try {
      const updated = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server;
      await daemonFetch(node, "/v1/servers", {
        method: "POST",
        body: JSON.stringify(specFromServer(updated)),
      });
    } catch {
      /* push best-effort; power actions retry */
    }
  }
  const st = node ? await statuses(new Map([[node.id, node]]), [s]) : new Map<string, string>();
  logActivity((req as Authed).user, "server.update", s.name, { name: patch.name }, req.ip);
  return { server: serverView({ ...s, ...patch, suspended: suspendedPatch }, node ?? null, st.get(s.id) ?? "unknown") };
});

app.delete("/api/admin/servers/:sid", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = (req.params as any).sid;
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const node = nodeMap().get(s.node_id);
  if (node) {
    try {
      await daemonFetch(node, `/v1/servers/${s.id}`, { method: "DELETE" });
    } catch {
      /* still remove locally */
    }
  }
  db.prepare("DELETE FROM servers WHERE id = ?").run(sid);
  db.prepare("UPDATE allocations SET server_id = NULL WHERE server_id = ?").run(sid);
  logActivity((req as Authed).user, "server.delete", s.name, { image: s.image }, req.ip);
  return { deleted: sid };
});

/* ------------------------------------------------------------ server transfer */

/**
 * Move a server to another node: stop it, stream its data directory from the
 * old daemon to the new one, register it there, then delete the source copy.
 * The panel DB is only updated once the new node has the files.
 */
app.post("/api/admin/servers/:sid/transfer", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = String((req.params as any).sid);
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const body = (req.body ?? {}) as { nodeId?: string; allocationId?: string };
  const targetId = String(body.nodeId ?? "");
  if (!targetId) return reply.status(400).send({ error: "nodeId is required" });
  if (targetId === s.node_id) return reply.status(400).send({ error: "server is already on that node" });

  const sourceRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(s.node_id) as Record<string, unknown> | undefined;
  const targetRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(targetId) as Record<string, unknown> | undefined;
  if (!sourceRow) return reply.status(502).send({ error: "source node is missing" });
  if (!targetRow) return reply.status(400).send({ error: "unknown target node" });
  const source = nodeFromRow(sourceRow as never);
  const target = nodeFromRow(targetRow as never);

  let allocation: { id: string; port: number; protocol: string } | null = null;
  const allocationId = String(body.allocationId ?? "");
  if (allocationId) {
    const alloc = db.prepare("SELECT * FROM allocations WHERE id = ?").get(allocationId) as
      | { id: string; node_id: string; port: number; protocol: string; server_id: string | null }
      | undefined;
    if (!alloc) return reply.status(400).send({ error: "unknown allocation" });
    if (alloc.node_id !== target.id) return reply.status(400).send({ error: "allocation belongs to a different node" });
    if (alloc.server_id) return reply.status(400).send({ error: "allocation already assigned" });
    allocation = { id: alloc.id, port: alloc.port, protocol: alloc.protocol };
  }

  // Build the target spec now so validation errors surface before we touch
  // the running server.
  const moved: Server = {
    ...s,
    node_id: target.id,
    ...(allocation
      ? { port: allocation.port, ports: JSON.stringify([{ port: allocation.port, protocol: allocation.protocol }]) }
      : {}),
  };
  const spec = specFromServer(moved);

  const fail = async (message: string) => {
    await daemonFetch(target, `/v1/servers/${sid}`, { method: "DELETE" }).catch(() => undefined);
    await daemonFetch(source, `/v1/servers/${sid}/power`, {
      method: "POST",
      body: JSON.stringify({ action: "start" }),
    }).catch(() => undefined);
    return reply.status(502).send({ error: message });
  };

  // Stop the source so its files are consistent while they are copied.
  try {
    const stop = await daemonFetch(source, `/v1/servers/${sid}/power`, {
      method: "POST",
      body: JSON.stringify({ action: "stop" }),
    }, 120_000);
    if (!stop.ok) return reply.status(502).send({ error: `could not stop source server: ${await stop.text()}` });
  } catch (err: any) {
    return reply.status(502).send({ error: `source node unreachable: ${err.message}` });
  }

  // Register on the target first: this pulls the image and surfaces any
  // container errors before we move data.
  try {
    const reg = await daemonFetch(target, "/v1/servers", {
      method: "POST",
      body: JSON.stringify(spec),
    }, 10 * 60_000);
    if (!reg.ok) return fail(`target node rejected registration: ${await reg.text()}`);
  } catch (err: any) {
    optionallyRestart(source, sid);
    return reply.status(502).send({ error: `target node unreachable: ${err.message}` });
  }

  // Stream the tar export straight into the target's import endpoint.
  try {
    const exported = await daemonFetchLong(source, `/v1/servers/${sid}/export`);
    if (!exported.ok || !exported.body) {
      return fail(`export failed: ${(await exported.text()).slice(0, 300)}`);
    }
    const imported = await fetch(`${daemonBase(target)}/v1/servers/${sid}/import`, {
      method: "POST",
      headers: {
        Authorization: daemonAuthHeader(target, `/v1/servers/${sid}/import`, "POST"),
        "Content-Type": "application/gzip",
      },
      body: exported.body as any,
      // Node's fetch needs this for a streaming request body.
      duplex: "half",
      signal: AbortSignal.timeout(900_000),
    } as any);
    if (!imported.ok) return fail(`import failed: ${(await imported.text()).slice(0, 300)}`);
  } catch (err: any) {
    return fail(`transfer failed: ${err.message}`);
  }

  // Data is safely on the target — commit the panel state.
  db.prepare("UPDATE servers SET node_id = ?, port = ?, ports = ? WHERE id = ?").run(
    target.id,
    moved.port ?? null,
    moved.ports,
    sid,
  );
  db.prepare("UPDATE allocations SET server_id = NULL WHERE server_id = ?").run(sid);
  if (allocation) {
    db.prepare("UPDATE allocations SET server_id = ? WHERE id = ?").run(sid, allocation.id);
  }

  // Remove the source container and its now-duplicated data.
  await daemonFetch(source, `/v1/servers/${sid}?purge=1`, { method: "DELETE" }).catch(() => undefined);

  const fresh = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server;
  logActivity((req as Authed).user, "server.transfer", s.name, {
    fromNode: source.name,
    toNode: target.name,
    allocationId: allocation?.id ?? undefined,
  }, req.ip);
  const st = await statuses(new Map([[target.id, target]]), [fresh]);
  return {
    server: serverView(fresh, target, st.get(fresh.id) ?? "unknown"),
    from: { id: source.id, name: source.name },
    to: { id: target.id, name: target.name },
  };
});

app.post("/api/admin/servers/:sid/suspend", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = String((req.params as any).sid);
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const suspended = Boolean(((req.body ?? {}) as { suspended?: boolean }).suspended);
  db.prepare("UPDATE servers SET suspended = ? WHERE id = ?").run(suspended ? 1 : 0, sid);
  const node = nodeMap().get(s.node_id);
  if (node) {
    try {
      const res = await daemonFetch(node, `/v1/servers/${sid}/suspend`, {
        method: "POST",
        body: JSON.stringify({ suspended }),
      });
      if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
    } catch (err: any) {
      return reply.status(502).send({ error: `node unreachable: ${err.message}` });
    }
  }
  logActivity((req as Authed).user, suspended ? "server.suspend" : "server.unsuspend", s.name, {}, req.ip);
  const fresh = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server;
  return { server: serverView(fresh, node ?? null, "unknown"), suspended };
});

app.post("/api/admin/servers/:sid/reinstall", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = String((req.params as any).sid);
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetchLong(node, `/v1/servers/${sid}/reinstall`, {
      method: "POST",
      body: "{}",
    }, 30 * 60_000);
    const text = await res.text();
    if (!res.ok) return reply.status(res.status).send({ error: text.slice(0, 500) });
    logActivity((req as Authed).user, "server.reinstall", s.name, {}, req.ip);
    return { ok: true, result: JSON.parse(text) };
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

app.post("/api/admin/servers/:sid/detect", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = String((req.params as any).sid);
  const s = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!s) return reply.status(404).send({ error: "not found" });
  const node = nodeMap().get(s.node_id);
  if (!node) return reply.status(502).send({ error: "server's node is missing" });
  try {
    const res = await daemonFetch(node, `/v1/servers/${sid}/detect`, {
      method: "POST",
      body: "{}",
    }, 5 * 60_000);
    const text = await res.text();
    if (!res.ok) return reply.status(res.status).send({ error: text.slice(0, 500) });
    logActivity((req as Authed).user, "server.detect", s.name, {}, req.ip);
    return { ok: true, result: JSON.parse(text) };
  } catch (err: any) {
    return reply.status(502).send({ error: `node unreachable: ${err.message}` });
  }
});

async function optionallyRestart(node: Node, sid: string) {
  await daemonFetch(node, `/v1/servers/${sid}/power`, {
    method: "POST",
    body: JSON.stringify({ action: "start" }),
  }).catch(() => undefined);
}

/** Duplicate a server's configuration and files onto the same or another node. */
app.post("/api/admin/servers/:sid/clone", async (req, reply) => {
  if (!requireAdmin(req as Authed, reply)) return;
  const sid = String((req.params as any).sid);
  const source = db.prepare("SELECT * FROM servers WHERE id = ?").get(sid) as Server | undefined;
  if (!source) return reply.status(404).send({ error: "not found" });
  const body = (req.body ?? {}) as { name?: string; nodeId?: string; allocationId?: string };
  const targetId = String(body.nodeId || source.node_id);
  const targetRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(targetId) as Record<string, unknown> | undefined;
  const sourceRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(source.node_id) as Record<string, unknown> | undefined;
  if (!targetRow) return reply.status(400).send({ error: "unknown target node" });
  if (!sourceRow) return reply.status(502).send({ error: "source node is missing" });
  const fromNode = nodeFromRow(sourceRow as never);
  const toNode = nodeFromRow(targetRow as never);

  let allocation: { id: string; port: number; protocol: string } | null = null;
  const allocationId = String(body.allocationId ?? "");
  if (allocationId) {
    const alloc = db.prepare("SELECT * FROM allocations WHERE id = ?").get(allocationId) as
      | { id: string; node_id: string; port: number; protocol: string; server_id: string | null }
      | undefined;
    if (!alloc || alloc.node_id !== targetId || alloc.server_id) {
      return reply.status(400).send({ error: "allocation is unavailable on that node" });
    }
    allocation = { id: alloc.id, port: alloc.port, protocol: alloc.protocol };
  }

  const newServer: Server = {
    ...source,
    id: id(),
    name: String(body.name || `${source.name} copy`).trim().slice(0, 120) || `${source.name} copy`,
    node_id: targetId,
    created_at: now(),
    last_backup_at: null,
    suspended: 0,
    ...(allocation
      ? { port: allocation.port, ports: JSON.stringify([{ port: allocation.port, protocol: allocation.protocol }]) }
      : {}),
  };

  let wasRunning = false;
  try {
    const status = await daemonFetch(fromNode, `/v1/servers/${sid}`, {}, 10_000);
    if (status.ok) {
      const data = (await status.json()) as { server?: { status?: string } };
      wasRunning = ["running", "started", "online"].includes(String(data.server?.status ?? "").toLowerCase());
      if (wasRunning) {
        await daemonFetch(fromNode, `/v1/servers/${sid}/power`, {
          method: "POST",
          body: JSON.stringify({ action: "stop" }),
        }, 120_000);
      }
    }
  } catch {
    /* cloning from an offline node is still possible if its files are on disk */
  }

  db.prepare(
    `INSERT INTO servers (id, name, user_id, node_id, image, env, ports, port, memory_mb, cpus, command,
      created_at, backup_every_hours, last_backup_at, egg_id, suspended, disk_limit_mb, network_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    newServer.id, newServer.name, newServer.user_id, newServer.node_id, newServer.image,
    newServer.env, newServer.ports, newServer.port, newServer.memory_mb, newServer.cpus,
    newServer.command, newServer.created_at, newServer.backup_every_hours, null,
    newServer.egg_id ?? null, newServer.suspended ?? 0, newServer.disk_limit_mb ?? 0,
    newServer.network_mode ?? "",
  );
  if (allocation) db.prepare("UPDATE allocations SET server_id = ? WHERE id = ?").run(newServer.id, allocation.id);

  const rollback = async () => {
    await daemonFetch(toNode, `/v1/servers/${newServer.id}`, { method: "DELETE" }).catch(() => undefined);
    db.prepare("DELETE FROM servers WHERE id = ?").run(newServer.id);
    db.prepare("UPDATE allocations SET server_id = NULL WHERE server_id = ?").run(newServer.id);
    if (wasRunning) {
      await daemonFetch(fromNode, `/v1/servers/${sid}/power`, {
        method: "POST",
        body: JSON.stringify({ action: "start" }),
      }).catch(() => undefined);
    }
  };

  try {
    const reg = await daemonFetch(toNode, "/v1/servers", {
      method: "POST",
      body: JSON.stringify(specFromServer(newServer)),
    }, 10 * 60_000);
    if (!reg.ok) { await rollback(); return reply.status(502).send({ error: `target node rejected registration: ${(await reg.text()).slice(0, 300)}` }); }
    const exported = await daemonFetchLong(fromNode, `/v1/servers/${sid}/export`);
    if (!exported.ok || !exported.body) { await rollback(); return reply.status(502).send({ error: `export failed: ${(await exported.text()).slice(0, 300)}` }); }
    const imported = await fetch(`${daemonBase(toNode)}/v1/servers/${newServer.id}/import`, {
      method: "POST",
      headers: { Authorization: daemonAuthHeader(toNode, `/v1/servers/${newServer.id}/import`, "POST"), "Content-Type": "application/gzip" },
      body: exported.body as any,
      duplex: "half",
      signal: AbortSignal.timeout(900_000),
    } as any);
    if (!imported.ok) { await rollback(); return reply.status(502).send({ error: `import failed: ${(await imported.text()).slice(0, 300)}` }); }
  } catch (err: any) {
    await rollback();
    return reply.status(502).send({ error: `clone failed: ${err.message}` });
  }

  if (wasRunning) {
    await daemonFetch(fromNode, `/v1/servers/${sid}/power`, {
      method: "POST",
      body: JSON.stringify({ action: "start" }),
    }).catch(() => undefined);
  }
  logActivity((req as Authed).user, "server.clone", newServer.name, { source: sid, nodeId: targetId }, req.ip);
  const st = await statuses(new Map([[targetId, toNode]]), [newServer]);
  return reply.status(201).send({
    server: serverView(newServer, toNode, st.get(newServer.id) ?? "unknown"),
    clonedFrom: sid,
  });
});

// ---------------------------------------------------------------- boot

const port = Number(process.env.AETHER_PANEL_PORT) || 3000;

// Serve the built client in production if it exists. The working directory
// depends on how the panel starts (repo root in Docker/Codespaces, panel/ for
// `npm run dev`), so accept both layouts.
const clientDist = [
  path.join(process.cwd(), "panel", "client", "dist"),
  path.join(process.cwd(), "client", "dist"),
].find((p) => fs.existsSync(p));
if (clientDist) {
  await app.register(fastifyStatic, { root: clientDist });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api")) return reply.status(404).send({ error: "not found" });
    return reply.sendFile("index.html");
  });
}

let serving = false;
let servePromise: Promise<void> | null = null;
let stopped = false;

/** In Codespaces, pre-register the local daemon so the user only has to register an account. */
function bootstrapCodespaceNode() {
  if (String(process.env.AETHER_CODESPACES ?? "").toLowerCase() !== "true") return;
  const count = (db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c;
  if (count > 0) return;
  const token = process.env.AETHER_TOKEN || "dev-codespace-token";
  db.prepare(
    "INSERT INTO nodes (id, name, host, daemon_port, token_enc, token_hint, token, created_at, heartbeat_enabled) VALUES (?, ?, ?, ?, ?, ?, '', ?, 1)",
  ).run(id(), "Codespace", "127.0.0.1", 8080, encryptNodeToken(token), maskToken(token), now());
  console.log("[codespace] auto-created node 'Codespace' (127.0.0.1:8080)");
}

async function gracefulExit(code = 0): Promise<void> {
  if (serving) {
    try { await sendHeartbeat("offline"); } catch { /* best effort */ }
  }
  process.exit(code);
}

process.once("SIGTERM", () => { void gracefulExit(0); });
process.once("SIGINT", () => { void gracefulExit(0); });

async function serve(): Promise<void> {
  if (servePromise) return servePromise;
  servePromise = (async () => {
    bootstrapCodespaceNode();
    await app.ready();
    setWsServer(app.server);
    startScheduler();
    const addr = await app.listen({ host: "0.0.0.0", port });
    serving = true;
    console.log(`aether panel api listening on ${addr}`);
    console.log(`open the client at http://localhost:${port}${clientDist ? "" : " (dev: client on :5173)"}`);
  })();
  return servePromise;
}

if ((process.env.AETHER_HA_ENABLED ?? "").toLowerCase() === "true") {
  // Active/passive: every instance shares the database file and competes for
  // the lease. Only the leader listens; standbys take over within ~15 seconds.
  const instanceId = process.env.AETHER_HA_INSTANCE || `${process.env.HOSTNAME || "aether"}-${crypto.randomUUID().slice(0, 8)}`;
  const lease = createHaLease(db, instanceId);
  console.log(`[ha] instance ${instanceId} started — waiting for leader lease`);
  const tick = async () => {
    if (stopped) return;
    try {
      if (lease.tryAcquire()) {
        if (!serving) await serve();
        else lease.heartbeat();
      } else if (serving) {
        console.warn("[ha] leadership lost — exiting so the supervisor can restart this instance as standby");
        stopped = true;
        lease.release();
        await app.close();
        await gracefulExit(0);
      }
    } catch (e) {
      console.error("[ha] lease check failed", e);
    }
  };
  const timer = setInterval(() => void tick(), 2_000);
  timer.unref?.();
  await tick();
} else {
  await serve();
}
