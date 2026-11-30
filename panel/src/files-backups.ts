import type { FastifyInstance, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import { accessFor, can } from "./access.js";
import { logActivity } from "./activity.js";
import { requireAuth } from "./auth.js";
import { daemonFetch, daemonBase, daemonAuthHeader } from "./daemon.js";
import { db, nodeFromRow, type Node, type Server, type User } from "./db.js";
import { s3Config, s3Enabled, s3Get, s3List, s3ObjectKey, s3Delete, s3Put } from "./s3.js";

type Authed = FastifyRequest & { user: User };

interface GuardResult {
  server: Server;
  node: Node;
  user: User;
}

/**
 * Access guard for per-server file/backup routes. `perm` selects the subuser
 * permission needed ("files" for the file manager, "backups" for archives);
 * owners and admins always pass.
 */
async function guard(
  req: FastifyRequest,
  reply: { status(int: number): { send(v: any): void } } & any,
  perm: "files" | "backups" = "files",
): Promise<GuardResult | null> {
  if (!requireAuth(req as Authed, reply)) return null;
  const user = (req as Authed).user;
  const server = db
    .prepare("SELECT * FROM servers WHERE id = ?")
    .get((req.params as any).id) as Server | undefined;
  if (!server) {
    reply.status(404).send({ error: "not found" });
    return null;
  }
  const access = accessFor(user, server);
  if (!can(access, perm)) {
    reply.status(403).send({ error: "not your server" });
    return null;
  }
  const nodeRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(server.node_id) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) {
    reply.status(502).send({ error: "node missing" });
    return null;
  }
  return { server, node: nodeFromRow(nodeRow as never), user };
}

function q(p: string): string {
  return encodeURIComponent(p);
}

// Streams a daemon response (or request) body through the panel.
async function pipe(
  reply: any,
  res: Response,
  headers: Record<string, string> = {},
) {
  reply.code(res.status);
  for (const [k, v] of Object.entries(headers)) reply.header(k, v);
  if (res.body) {
    Readable.fromWeb(res.body as any).pipe(reply.raw);
    return reply;
  }
  reply.send();
  return reply;
}

async function readDaemon(res: Response, reply: any) {
  const text = await res.text();
  if (!res.ok) {
    reply.code(res.status).send({ error: text });
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export function registerFilesBackups(app: FastifyInstance) {
  // Raw octet-stream bodies (uploads) arrive as buffers.
  app.addContentTypeParser(
    /^(application\/octet-stream|multipart\/form-data)/,
    { parseAs: "buffer" },
    (_req, body, done) => done(null, body),
  );

  app.get("/api/servers/:id/files", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    const res = await daemonFetch(
      g.node,
      `/v1/files/${g.server.id}?path=${q(String((req.query as any)?.path ?? ""))}`,
    );
    if (!res.ok) return { error: await res.text() };
    return readDaemon(res, reply);
  });

  app.get("/api/servers/:id/files/read", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    return pipe(
      reply,
      await daemonFetch(
        g.node,
        `/v1/files/${g.server.id}/read?path=${q(String((req.query as any).path ?? ""))}`,
      ),
    );
  });

  // Text file editor save: {path, content}
  app.post("/api/servers/:id/files/write", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    const { path: path, content } = (req.body ?? {}) as { path?: string; content?: string };
    if (!path) {
      reply.code(400).send({ error: "path required" });
      return;
    }
    const res = await daemonFetch(g.node, `/v1/files/${g.server.id}/write?path=${q(path)}`, {
      method: "POST",
      body: content ?? "",
    });
    logActivity(g.user, "file.write", g.server.name, { path }, req.ip);
    return readDaemon(res, reply);
  });

  // Binary upload: raw body to ?path=/plugins/foo.jar
  app.post("/api/servers/:id/files/upload", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    const res = await daemonFetch(
      g.node,
      `/v1/files/${g.server.id}/upload?path=${q(String((req.query as any).path ?? ""))}`,
      {
        method: "POST",
        body: Buffer.isBuffer(req.body)
          ? new Uint8Array(req.body)
          : ((req.body as any)?.buffer ?? req.body ?? ""),
      },
    );
    logActivity(g.user, "file.upload", g.server.name, { path: String((req.query as any)?.path ?? "") }, req.ip);
    return readDaemon(res, reply);
  });

  // Download a folder as tar.gz
  app.get("/api/servers/:id/files/tar", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    const sname = g.server.name.replace(/[^\w-]/g, "");
    return pipe(reply, await daemonFetch(
      g.node,
      `/v1/files/${g.server.id}/tar?path=${q(String((req.query as any).path ?? ""))}`,
    ), {
      "Content-Disposition": `attachment; filename=${JSON.stringify(`${sname}-files.tar.gz`)}`,
    });
  });

  // mkdir | delete | rename — {action, path, to?}
  app.post("/api/servers/:id/files", async (req, reply) => {
    const g = await guard(req, reply, "files");
    if (!g) return;
    const body = (req.body ?? {}) as { action?: string; path?: string; to?: string };
    const route = { mkdir: "mkdir", delete: "delete", rename: "rename" }[body.action ?? ""];
    if (!route || !body.path || (body.action === "rename" && !body.to)) {
      reply.code(400).send({ error: "invalid action" });
      return;
    }
    let res: Response;
    if (route === "rename") {
      res = await daemonFetch(g.node, `/v1/files/${g.server.id}/rename`, {
        method: "POST",
        body: JSON.stringify({ from: body.path, to: body.to }),
      });
    } else {
      res = await daemonFetch(g.node, `/v1/files/${g.server.id}/${route}?path=${q(body.path)}`, {
        method: "POST",
        body: "",
      });
    }
    logActivity(g.user, `file.${route}`, g.server.name, { path: body.path, to: body.to }, req.ip);
    return readDaemon(res, reply);
  });

  // ------------------------------------------------------------------ backups

  app.get("/api/servers/:id/backups", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    return readDaemon(await daemonFetch(g.node, `/v1/backups/${g.server.id}`), reply);
  });

  app.post("/api/servers/:id/backups", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    const out = readDaemon(
      // long snapshot time is fine; fetch has its own 15s cap in daemonFetch
      await fetchDaemonLong(g.node, `/v1/backups/${g.server.id}`, "POST"),
      reply,
    );
    logActivity(g.user, "backup.create", g.server.name, {}, req.ip);
    return out;
  });

  /* ---------------------------------------------------------- S3 backups */

  const validBid = (bid: string) => /^[A-Za-z0-9._-]+$/.test(bid);

  app.get("/api/servers/:id/backups/s3", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    if (!s3Enabled()) return { configured: false, backups: [] };
    try {
      const objects = await s3List(g.server.id);
      return {
        configured: true,
        prefix: s3Config()?.prefix ?? "",
        backups: objects.map((o) => ({
          id: o.bid,
          key: o.key,
          sizeBytes: o.size,
          createdAt: o.lastModified,
        })),
      };
    } catch (e) {
      return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 list failed" });
    }
  });

  // Upload an existing local backup to the configured bucket.
  app.post("/api/servers/:id/backups/s3/:bid", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    if (!s3Enabled()) return reply.status(400).send({ error: "S3 is not configured" });
    const bid = String((req.params as any).bid);
    if (!validBid(bid)) return reply.status(400).send({ error: "invalid backup id" });
    const cfg = s3Config();
    if (!cfg) return reply.status(400).send({ error: "S3 is not configured" });
    try {
      const res = await daemonFetch(g.node, `/v1/backups/${g.server.id}/${q(bid)}`, {}, 900_000);
      if (!res.ok) return reply.status(res.status).send({ error: (await res.text()).slice(0, 300) });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024 * 1024) {
        return reply.status(413).send({ error: "backup is larger than 2 GB — download it and upload manually" });
      }
      await s3Put(s3ObjectKey(cfg, g.server.id, bid), buf);
      logActivity(g.user, "backup.s3_upload", g.server.name, { backupId: bid, sizeBytes: buf.length }, req.ip);
      return { uploaded: bid, sizeBytes: buf.length };
    } catch (e) {
      return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 upload failed" });
    }
  });

  app.get("/api/servers/:id/backups/s3/:bid", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    if (!s3Enabled()) return reply.status(400).send({ error: "S3 is not configured" });
    const bid = String((req.params as any).bid);
    if (!validBid(bid)) return reply.status(400).send({ error: "invalid backup id" });
    const cfg = s3Config();
    if (!cfg) return reply.status(400).send({ error: "S3 is not configured" });
    try {
      const res = await s3Get(s3ObjectKey(cfg, g.server.id, bid));
      return pipe(reply, res, {
        "Content-Disposition": `attachment; filename=${JSON.stringify(`${bid}.tar.gz`)}`,
      });
    } catch (e) {
      return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 download failed" });
    }
  });

  // Download from S3 and replace the server's data directory (server stopped).
  app.post("/api/servers/:id/backups/s3/:bid/restore", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    if (!s3Enabled()) return reply.status(400).send({ error: "S3 is not configured" });
    const bid = String((req.params as any).bid);
    if (!validBid(bid)) return reply.status(400).send({ error: "invalid backup id" });
    const cfg = s3Config();
    if (!cfg) return reply.status(400).send({ error: "S3 is not configured" });
    try {
      const object = await s3Get(s3ObjectKey(cfg, g.server.id, bid));
      if (!object.body) return reply.status(502).send({ error: "S3 returned an empty body" });
      const imported = await fetch(`${daemonBase(g.node)}/v1/servers/${g.server.id}/import`, {
        method: "POST",
        headers: {
          Authorization: daemonAuthHeader(g.node, `/v1/servers/${g.server.id}/import`, "POST"),
          "Content-Type": "application/gzip",
        },
        body: object.body as any,
        duplex: "half",
        signal: AbortSignal.timeout(900_000),
      } as any);
      if (!imported.ok) {
        return reply.status(502).send({ error: (await imported.text()).slice(0, 300) });
      }
      logActivity(g.user, "backup.s3_restore", g.server.name, { backupId: bid }, req.ip);
      return { restored: bid, status: "stopped" };
    } catch (e) {
      return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 restore failed" });
    }
  });

  app.delete("/api/servers/:id/backups/s3/:bid", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    if (!s3Enabled()) return reply.status(400).send({ error: "S3 is not configured" });
    const bid = String((req.params as any).bid);
    if (!validBid(bid)) return reply.status(400).send({ error: "invalid backup id" });
    const cfg = s3Config();
    if (!cfg) return reply.status(400).send({ error: "S3 is not configured" });
    try {
      await s3Delete(s3ObjectKey(cfg, g.server.id, bid));
      logActivity(g.user, "backup.s3_delete", g.server.name, { backupId: bid }, req.ip);
      return { deleted: bid };
    } catch (e) {
      return reply.status(502).send({ error: e instanceof Error ? e.message : "S3 delete failed" });
    }
  });

  app.get("/api/servers/:id/backups/:bid", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    const bid = String((req.params as any).bid);
    return pipe(reply, await daemonFetch(
      g.node,
      `/v1/backups/${g.server.id}/${q(bid)}`,
    ), {
      "Content-Disposition": `attachment; filename=${JSON.stringify(`${bid}.tar.gz`)}`,
    });
  });

  app.post("/api/servers/:id/backups/:bid/restore", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    const res = await fetchDaemonLong(
      g.node,
      `/v1/backups/${g.server.id}/${q(String((req.params as any).bid))}/restore`,
      "POST",
    );
    logActivity(g.user, "backup.restore", g.server.name, { backupId: String((req.params as any).bid) }, req.ip);
    return readDaemon(res, reply);
  });

  app.delete("/api/servers/:id/backups/:bid", async (req, reply) => {
    const g = await guard(req, reply, "backups");
    if (!g) return;
    logActivity(g.user, "backup.delete", g.server.name, { backupId: String((req.params as any).bid) }, req.ip);
    return readDaemon(
      await daemonFetch(g.node, `/v1/backups/${g.server.id}/${q(String((req.params as any).bid))}`, {
        method: "DELETE",
      }),
      reply,
    );
  });
}

// Backup create/restore can outlive the general 15s daemon timeout.
function fetchDaemonLong(node: Node, path: string, method: string): Promise<Response> {
  return fetch(daemonBase(node) + path, {
    method,
    headers: { Authorization: daemonAuthHeader(node, path, method) },
    signal: AbortSignal.timeout(900_000),
  });
}
