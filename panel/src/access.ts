import { db } from "./db.js";

/**
 * Per-server access model, Pterodactyl "subuser" style.
 *
 *   - admins can do everything on every server
 *   - owners can do everything on their own server
 *   - subusers get an explicit permission list (see server_subusers table)
 *
 * Permission keys are coarse-grained on purpose: they map 1:1 onto the tabs
 * and actions the UI offers.
 */

export const SUBUSER_PERMS = [
  "console.view",
  "console.send",
  "power",
  "files",
  "backups",
  "rcon",
  "databases",
] as const;

export type SubuserPerm = (typeof SUBUSER_PERMS)[number];

export function isSubuserPerm(p: unknown): p is SubuserPerm {
  return typeof p === "string" && (SUBUSER_PERMS as readonly string[]).includes(p);
}

export interface Access {
  allowed: boolean;
  level: "admin" | "owner" | "subuser" | "none";
  perms: Set<string>;
}

const FULL = new Set<string>(["console.view", "console.send", "power", "files", "backups", "rcon", "databases"]);

export function loadSubuserPerms(serverId: string, userId: string): Set<string> | null {
  const row = db
    .prepare("SELECT permissions FROM server_subusers WHERE server_id = ? AND user_id = ?")
    .get(serverId, userId) as { permissions: string } | undefined;
  if (!row) return null;
  let list: unknown = [];
  try {
    list = JSON.parse(row.permissions || "[]");
  } catch {
    /* fall through */
  }
  const perms = new Set<string>();
  if (Array.isArray(list)) {
    for (const p of list) if (isSubuserPerm(p)) perms.add(p);
  }
  return perms;
}

export function accessFor(
  user: { id: string; role: string } | null | undefined,
  server: { id: string; user_id: string },
): Access {
  if (!user) return { allowed: false, level: "none", perms: new Set() };
  if (user.role === "admin") return { allowed: true, level: "admin", perms: FULL };
  if (server.user_id === user.id) return { allowed: true, level: "owner", perms: FULL };
  const perms = loadSubuserPerms(server.id, user.id);
  if (perms) return { allowed: true, level: "subuser", perms };
  return { allowed: false, level: "none", perms: new Set() };
}

export function can(access: Access, perm: SubuserPerm): boolean {
  return access.allowed && access.perms.has(perm);
}

export interface SubuserRow {
  serverId: string;
  userId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  permissions: string[];
  createdAt: number;
}

export function subusersOf(serverId: string): SubuserRow[] {
  const rows = db
    .prepare(
      `SELECT ss.user_id AS user_id, ss.permissions AS permissions, ss.created_at AS created_at,
              u.email AS email, u.display_name AS display_name, u.avatar_url AS avatar_url
       FROM server_subusers ss JOIN users u ON u.id = ss.user_id
       WHERE ss.server_id = ? ORDER BY ss.created_at`,
    )
    .all(serverId) as Array<{
    user_id: string;
    permissions: string;
    created_at: number;
    email: string;
    display_name: string | null;
    avatar_url: string | null;
  }>;
  return rows.map((r) => ({
    serverId,
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name || r.email.split("@")[0],
    avatarUrl: r.avatar_url,
    permissions: safePerms(r.permissions),
    createdAt: r.created_at,
  }));
}

function safePerms(raw: string): string[] {
  try {
    const list = JSON.parse(raw || "[]");
    return Array.isArray(list) ? list.filter(isSubuserPerm) : [];
  } catch {
    return [];
  }
}

/** All servers a user can see as a subuser (joined with the server rows). */
export function subuserServerIds(userId: string): Map<string, string[]> {
  const rows = db
    .prepare("SELECT server_id, permissions FROM server_subusers WHERE user_id = ?")
    .all(userId) as Array<{ server_id: string; permissions: string }>;
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.server_id, safePerms(r.permissions));
  return out;
}
