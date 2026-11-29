import crypto from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { accessFor, can, subusersOf, SUBUSER_PERMS, isSubuserPerm } from "./access.js";
import { logActivity, recentActivity, activityActions } from "./activity.js";
import { requireAdmin, requireAuth } from "./auth.js";
import { daemonFetch, specFromServer } from "./daemon.js";
import {
  db,
  allNodeRows,
  nodeFromRow,
  type Egg,
  type Node,
  type Server,
  type User,
} from "./db.js";

type Authed = FastifyRequest & { user: User };

interface AllocationRow {
  id: string;
  node_id: string;
  ip: string;
  port: number;
  protocol: string;
  alias: string;
  server_id: string | null;
  created_at: number;
}

const id = () => crypto.randomUUID();
const now = () => Date.now();

function validPort(p: number): boolean {
  return Number.isInteger(p) && p > 0 && p <= 65535;
}

function allocationView(a: AllocationRow) {
  const server = a.server_id
    ? (db.prepare("SELECT id, name FROM servers WHERE id = ?").get(a.server_id) as
        | { id: string; name: string }
        | undefined)
    : undefined;
  const node = db.prepare("SELECT id, name, host FROM nodes WHERE id = ?").get(a.node_id) as
    | { id: string; name: string; host: string }
    | undefined;
  return {
    id: a.id,
    nodeId: a.node_id,
    node: node ?? null,
    ip: a.ip,
    port: a.port,
    protocol: a.protocol,
    alias: a.alias,
    serverId: a.server_id,
    server: server ?? null,
    createdAt: a.created_at,
  };
}

/** Resolve RCON details for a server from its egg + env. Returns null when the
 *  egg has no RCON port or the env has no password set. */
function rconConfig(server: Server): { host: string; port: number; password: string } | null {
  if (!server.egg_id) return null;
  const egg = db.prepare("SELECT * FROM eggs WHERE id = ?").get(server.egg_id) as Egg | undefined;
  if (!egg?.rcon_port) return null;
  let env: Record<string, string> = {};
  try {
    env = JSON.parse(server.env || "{}");
  } catch {
    /* ignore */
  }
  const password = env.RCON_PASSWORD || env.RCONPASS || "";
  if (!password) return null;
  // The daemon dials the host-side mapped port on loopback.
  return { host: "127.0.0.1", port: Number(egg.rcon_port), password };
}

function nodeMap(): Map<string, Node> {
  return new Map(allNodeRows().map((r) => [r.id, nodeFromRow(r)]));
}

/** Owner/admin guard for per-server admin-ish routes (subuser management). */
function requireServerManager(
  req: FastifyRequest,
  reply: any,
  serverId: string,
): { user: User; server: Server } | null {
  if (!requireAuth(req as Authed, reply)) return null;
  const user = (req as Authed).user;
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as Server | undefined;
  if (!server) {
    reply.status(404).send({ error: "not found" });
    return null;
  }
  if (user.role !== "admin" && server.user_id !== user.id) {
    reply.status(403).send({ error: "only the owner or an admin can manage subusers" });
    return null;
  }
  return { user, server };
}

/** Access guard for per-server action routes (command / rcon / players). */
function requireServerAccess(
  req: FastifyRequest,
  reply: any,
  serverId: string,
  perm: string,
): { user: User; server: Server } | null {
  if (!requireAuth(req as Authed, reply)) return null;
  const user = (req as Authed).user;
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as Server | undefined;
  if (!server) {
    reply.status(404).send({ error: "not found" });
    return null;
  }
  const access = accessFor(user, server);
  if (!can(access, perm as never)) {
    reply.status(403).send({ error: `missing permission: ${perm}` });
    return null;
  }
  return { user, server };
}

/** "There are 2 of a max of 20 players online: Alice, Bob" → ["Alice","Bob"] */
function parseMinecraftList(raw: string): string[] {
  const idx = raw.indexOf("online:");
  if (idx < 0) return [];
  return raw
    .slice(idx + 7)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function registerExtensions(app: FastifyInstance) {
  /* ------------------------------------------------------------ activity */

  app.get("/api/admin/activity", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const q = (req.query ?? {}) as Record<string, string>;
    const result = recentActivity({
      limit: q.limit ? Number(q.limit) : 50,
      offset: q.offset ? Number(q.offset) : 0,
      action: q.action || undefined,
      userId: q.userId || undefined,
    });
    return { ...result, actions: activityActions() };
  });

  app.get("/api/activity", async (req, reply) => {
    if (!requireAuth(req as Authed, reply)) return;
    const user = (req as Authed).user;
    const q = (req.query ?? {}) as Record<string, string>;
    const result = recentActivity({
      limit: q.limit ? Number(q.limit) : 50,
      offset: q.offset ? Number(q.offset) : 0,
      userId: user.id,
    });
    return result;
  });

  /* ---------------------------------------------------------- allocations */

  app.get("/api/admin/allocations", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const q = (req.query ?? {}) as Record<string, string>;
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.nodeId) {
      where.push("node_id = ?");
      args.push(q.nodeId);
    }
    if (q.free === "1" || q.free === "true") {
      where.push("server_id IS NULL");
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = db
      .prepare(`SELECT * FROM allocations ${clause} ORDER BY node_id, port`)
      .all(...args) as AllocationRow[];
    return { allocations: rows.map(allocationView) };
  });

  // Bulk-create a port range on one node — the Pterodactyl allocation model.
  app.post("/api/admin/allocations", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const nodeId = String(body.nodeId ?? "");
    const ip = String(body.ip ?? "").trim() || "0.0.0.0";
    const alias = String(body.alias ?? "").trim().slice(0, 200);
    const protocol = body.protocol === "udp" ? "udp" : "tcp";
    const portStart = Math.round(Number(body.portStart));
    const portEnd = body.portEnd == null ? portStart : Math.round(Number(body.portEnd));
    if (!nodeId || !db.prepare("SELECT id FROM nodes WHERE id = ?").get(nodeId)) {
      return reply.status(400).send({ error: "unknown node" });
    }
    if (!validPort(portStart) || !validPort(portEnd) || portEnd < portStart) {
      return reply.status(400).send({ error: "invalid port range" });
    }
    if (portEnd - portStart >= 512) {
      return reply.status(400).send({ error: "range too large — max 512 ports per call" });
    }
    const ins = db.prepare(
      `INSERT INTO allocations (id, node_id, ip, port, protocol, alias, server_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    );
    let created = 0;
    let skipped = 0;
    for (let port = portStart; port <= portEnd; port++) {
      try {
        ins.run(id(), nodeId, ip, port, protocol, alias, now());
        created++;
      } catch {
        skipped++; // (node, port, protocol) already exists
      }
    }
    const user = (req as Authed).user;
    logActivity(user, "allocations.create", nodeId, { ip, portStart, portEnd, protocol, created, skipped }, req.ip);
    return reply.status(201).send({ created, skipped });
  });

  app.patch("/api/admin/allocations/:aid", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const aid = (req.params as Record<string, string>).aid;
    const row = db.prepare("SELECT * FROM allocations WHERE id = ?").get(aid) as AllocationRow | undefined;
    if (!row) return reply.status(404).send({ error: "not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ip = body.ip === undefined ? row.ip : String(body.ip).trim() || row.ip;
    const alias = body.alias === undefined ? row.alias : String(body.alias).trim().slice(0, 200);
    db.prepare("UPDATE allocations SET ip = ?, alias = ? WHERE id = ?").run(ip, alias, aid);
    logActivity((req as Authed).user, "allocations.update", aid, { ip, alias }, req.ip);
    return { allocation: allocationView(db.prepare("SELECT * FROM allocations WHERE id = ?").get(aid) as AllocationRow) };
  });

  app.delete("/api/admin/allocations/:aid", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const aid = (req.params as Record<string, string>).aid;
    const row = db.prepare("SELECT * FROM allocations WHERE id = ?").get(aid) as AllocationRow | undefined;
    if (!row) return reply.status(404).send({ error: "not found" });
    if (row.server_id) {
      return reply.status(400).send({ error: "allocation is assigned to a server — unassign it first" });
    }
    db.prepare("DELETE FROM allocations WHERE id = ?").run(aid);
    logActivity((req as Authed).user, "allocations.delete", aid, { port: row.port }, req.ip);
    return { deleted: aid };
  });

  app.post("/api/admin/allocations/:aid/assign", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const aid = (req.params as Record<string, string>).aid;
    const alloc = db.prepare("SELECT * FROM allocations WHERE id = ?").get(aid) as AllocationRow | undefined;
    if (!alloc) return reply.status(404).send({ error: "not found" });
    if (alloc.server_id) return reply.status(400).send({ error: "allocation already assigned" });
    const serverId = String((req.body as any)?.serverId ?? "");
    const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as Server | undefined;
    if (!server) return reply.status(400).send({ error: "unknown server" });
    if (server.node_id !== alloc.node_id) {
      return reply.status(400).send({ error: "server lives on a different node than the allocation" });
    }
    // Move any previous primary allocation off this server.
    db.prepare("UPDATE allocations SET server_id = NULL WHERE server_id = ?").run(serverId);
    db.prepare("UPDATE allocations SET server_id = ? WHERE id = ?").run(serverId, aid);
    const ports = JSON.stringify([{ port: alloc.port, protocol: alloc.protocol }]);
    db.prepare("UPDATE servers SET port = ?, ports = ? WHERE id = ?").run(alloc.port, ports, serverId);
    const node = nodeMap().get(server.node_id);
    if (node) {
      try {
        const fresh = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as Server;
        await daemonFetch(node, "/v1/servers", {
          method: "POST",
          body: JSON.stringify(specFromServer(fresh)),
        });
      } catch {
        /* pushed on next power action */
      }
    }
    logActivity((req as Authed).user, "allocations.assign", aid, { serverId, port: alloc.port }, req.ip);
    return { allocation: allocationView(alloc) };
  });

  app.post("/api/admin/allocations/:aid/unassign", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const aid = (req.params as Record<string, string>).aid;
    const alloc = db.prepare("SELECT * FROM allocations WHERE id = ?").get(aid) as AllocationRow | undefined;
    if (!alloc) return reply.status(404).send({ error: "not found" });
    if (!alloc.server_id) return reply.status(400).send({ error: "allocation is not assigned" });
    db.prepare("UPDATE allocations SET server_id = NULL WHERE id = ?").run(aid);
    logActivity((req as Authed).user, "allocations.unassign", aid, { serverId: alloc.server_id }, req.ip);
    return { allocation: allocationView({ ...alloc, server_id: null }) };
  });

  /* ------------------------------------------------------------- subusers */

  app.get("/api/servers/:id/subusers", async (req, reply) => {
    const g = requireServerManager(req, reply, (req.params as Record<string, string>).id);
    if (!g) return;
    return { subusers: subusersOf(g.server.id), availablePerms: SUBUSER_PERMS };
  });

  app.post("/api/servers/:id/subusers", async (req, reply) => {
    const g = requireServerManager(req, reply, (req.params as Record<string, string>).id);
    if (!g) return;
    const body = (req.body ?? {}) as { email?: string; permissions?: unknown };
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!email) return reply.status(400).send({ error: "email is required" });
    const target = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as User | undefined;
    if (!target) {
      return reply.status(400).send({ error: "no user with that email — ask them to register first" });
    }
    if (target.id === g.server.user_id) {
      return reply.status(400).send({ error: "the owner already has full access to this server" });
    }
    const perms = Array.isArray(body.permissions) ? body.permissions.filter(isSubuserPerm) : [];
    const clash = db
      .prepare("SELECT 1 FROM server_subusers WHERE server_id = ? AND user_id = ?")
      .get(g.server.id, target.id);
    if (clash) return reply.status(400).send({ error: "this user already has access" });
    db.prepare(
      `INSERT INTO server_subusers (server_id, user_id, permissions, created_at, invited_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(g.server.id, target.id, JSON.stringify(perms), now(), g.user.id);
    logActivity(g.user, "subusers.add", g.server.name, { email, permissions: perms }, req.ip);
    return reply.status(201).send({ subusers: subusersOf(g.server.id) });
  });

  app.patch("/api/servers/:id/subusers/:uid", async (req, reply) => {
    const g = requireServerManager(req, reply, (req.params as Record<string, string>).id);
    if (!g) return;
    const uid = (req.params as Record<string, string>).uid;
    const row = db
      .prepare("SELECT 1 FROM server_subusers WHERE server_id = ? AND user_id = ?")
      .get(g.server.id, uid);
    if (!row) return reply.status(404).send({ error: "subuser not found" });
    const body = (req.body ?? {}) as { permissions?: unknown };
    const perms = Array.isArray(body.permissions) ? body.permissions.filter(isSubuserPerm) : [];
    db.prepare("UPDATE server_subusers SET permissions = ? WHERE server_id = ? AND user_id = ?").run(
      JSON.stringify(perms),
      g.server.id,
      uid,
    );
    logActivity(g.user, "subusers.update", g.server.name, { userId: uid, permissions: perms }, req.ip);
    return { subusers: subusersOf(g.server.id) };
  });

  app.delete("/api/servers/:id/subusers/:uid", async (req, reply) => {
    const g = requireServerManager(req, reply, (req.params as Record<string, string>).id);
    if (!g) return;
    const uid = (req.params as Record<string, string>).uid;
    const row = db
      .prepare("SELECT 1 FROM server_subusers WHERE server_id = ? AND user_id = ?")
      .get(g.server.id, uid);
    if (!row) return reply.status(404).send({ error: "subuser not found" });
    db.prepare("DELETE FROM server_subusers WHERE server_id = ? AND user_id = ?").run(g.server.id, uid);
    logActivity(g.user, "subusers.remove", g.server.name, { userId: uid }, req.ip);
    return { subusers: subusersOf(g.server.id) };
  });

  /* --------------------------------------------- console command + RCON */

  // HTTP command channel: forwards a single command into the container stdin.
  app.post("/api/servers/:id/command", async (req, reply) => {
    const g = requireServerAccess(req, reply, (req.params as Record<string, string>).id, "console.send");
    if (!g) return;
    const command = String((req.body as any)?.command ?? "").slice(0, 1000);
    if (!command.trim()) return reply.status(400).send({ error: "command is required" });
    const node = nodeMap().get(g.server.node_id);
    if (!node) return reply.status(502).send({ error: "server's node is missing" });
    try {
      const res = await daemonFetch(node, `/v1/servers/${g.server.id}/command`, {
        method: "POST",
        body: JSON.stringify({ command }),
      });
      if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
      return res.json();
    } catch (err: any) {
      return reply.status(502).send({ error: `node unreachable: ${err.message}` });
    }
  });

  // Generic RCON execution for eggs that define an rcon_port.
  app.post("/api/servers/:id/rcon", async (req, reply) => {
    const g = requireServerAccess(req, reply, (req.params as Record<string, string>).id, "rcon");
    if (!g) return;
    const cfg = rconConfig(g.server);
    if (!cfg) {
      return reply.status(400).send({
        error: "RCON is not configured on this server — its egg needs an RCON port and RCON_PASSWORD set in env",
      });
    }
    const command = String((req.body as any)?.command ?? "").slice(0, 1000);
    if (!command.trim()) return reply.status(400).send({ error: "command is required" });
    const node = nodeMap().get(g.server.node_id);
    if (!node) return reply.status(502).send({ error: "server's node is missing" });
    try {
      const res = await daemonFetch(node, `/v1/servers/${g.server.id}/rcon`, {
        method: "POST",
        body: JSON.stringify({ ...cfg, command }),
      });
      if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
      logActivity(g.user, "server.rcon", g.server.name, { command }, req.ip);
      return res.json();
    } catch (err: any) {
      return reply.status(502).send({ error: `node unreachable: ${err.message}` });
    }
  });

  // Player list via RCON (`list`) — parsed for Minecraft, raw otherwise.
  app.get("/api/servers/:id/players", async (req, reply) => {
    const g = requireServerAccess(req, reply, (req.params as Record<string, string>).id, "rcon");
    if (!g) return;
    const cfg = rconConfig(g.server);
    if (!cfg) {
      return reply.status(400).send({
        error: "RCON is not configured on this server — its egg needs an RCON port and RCON_PASSWORD set in env",
      });
    }
    const node = nodeMap().get(g.server.node_id);
    if (!node) return reply.status(502).send({ error: "server's node is missing" });
    try {
      const res = await daemonFetch(node, `/v1/servers/${g.server.id}/rcon`, {
        method: "POST",
        body: JSON.stringify({ ...cfg, command: "list" }),
      });
      if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
      const data = (await res.json()) as { response?: string };
      const raw = data.response ?? "";
      return { raw, players: parseMinecraftList(raw) };
    } catch (err: any) {
      return reply.status(502).send({ error: `node unreachable: ${err.message}` });
    }
  });

  /* ------------------------------------------------ node stats (admin) */

  app.get("/api/admin/nodes/:nid/stats", async (req, reply) => {
    if (!requireAdmin(req as Authed, reply)) return;
    const nid = (req.params as Record<string, string>).nid;
    const node = nodeMap().get(nid);
    if (!node) return reply.status(404).send({ error: "not found" });
    try {
      const res = await daemonFetch(node, "/v1/node/stats", {}, 5_000);
      if (!res.ok) return reply.status(res.status).send({ error: await res.text() });
      return res.json();
    } catch (err: any) {
      return reply.status(502).send({ error: `node unreachable: ${err.message}` });
    }
  });
}
