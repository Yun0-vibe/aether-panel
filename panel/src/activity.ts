import { db } from "./db.js";
import { notifyWebhook } from "./webhooks.js";

/**
 * Pterodactyl-style activity log: who did what, to what, when — written from
 * the mutating routes and readable by admins (all) and users (own actions).
 */

export interface ActivityEntry {
  id: number;
  userId: string | null;
  userEmail: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
  createdAt: number;
}

const MAX_ROWS = 20_000;

export function logActivity(
  user: { id: string; email: string } | null | undefined,
  action: string,
  target = "",
  detail: Record<string, unknown> = {},
  ip = "",
): void {
  try {
    db.prepare(
      `INSERT INTO activity (user_id, user_email, action, target, detail, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      user?.id ?? null,
      user?.email ?? "",
      action,
      target.slice(0, 300),
      JSON.stringify(detail).slice(0, 2000),
      ip,
      Date.now(),
    );
    notifyWebhook(action, { target, detail, user: user?.email ?? "", ip, at: Date.now() });
    // Opportunistic cap so the table cannot grow forever.
    const count = (db.prepare("SELECT COUNT(*) AS c FROM activity").get() as { c: number }).c;
    if (count > MAX_ROWS) {
      db.prepare(
        `DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY created_at DESC LIMIT -1 OFFSET ?)`,
      ).run(MAX_ROWS);
    }
  } catch {
    /* audit failures must never break the request */
  }
}

export interface ActivityQuery {
  limit?: number;
  offset?: number;
  action?: string;
  userId?: string;
}

export function recentActivity(q: ActivityQuery = {}): { entries: ActivityEntry[]; total: number } {
  const limit = Math.min(Math.max(1, Number(q.limit) || 50), 200);
  const offset = Math.max(0, Number(q.offset) || 0);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.action) {
    where.push("action = ?");
    args.push(q.action);
  }
  if (q.userId) {
    where.push("user_id = ?");
    args.push(q.userId);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM activity ${clause}`).get(...args) as { c: number }
  ).c;
  const rows = db
    .prepare(`SELECT * FROM activity ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset) as Array<Record<string, unknown>>;
  return { entries: rows.map(rowToEntry), total };
}

export function activityActions(): string[] {
  const rows = db
    .prepare("SELECT DISTINCT action FROM activity ORDER BY action")
    .all() as Array<{ action: string }>;
  return rows.map((r) => r.action);
}

function rowToEntry(r: Record<string, unknown>): ActivityEntry {
  return {
    id: Number(r.id),
    userId: (r.user_id as string) ?? null,
    userEmail: String(r.user_email ?? ""),
    action: String(r.action ?? ""),
    target: String(r.target ?? ""),
    detail: String(r.detail ?? "{}"),
    ip: String(r.ip ?? ""),
    createdAt: Number(r.created_at ?? 0),
  };
}
