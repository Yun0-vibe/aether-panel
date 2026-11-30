import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { accessFor, can } from "./access.js";
import { hasSecondFactor } from "./auth.js";
import { db, getSetting, nodeFromRow, type Server } from "./db.js";

let wss: WebSocketServer | null = null;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header?.split(";") ?? []) {
    if (!part.trim()) continue;
    const i = part.indexOf("=");
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* ignore malformed cookie */
    }
  }
  return out;
}

interface ConsoleAccess {
  canView: boolean;
  canSend: boolean;
}

/** Session-backed socket authorization: owners, admins, and subusers with
 *  console.view get a console. Sending commands additionally needs
 *  console.send (checked per message below). */
function authorizeSession(req: IncomingMessage, serverId: string): ConsoleAccess | null {
  const token = parseCookies(req.headers.cookie)["ae_session"];
  if (!token) return null;
  const user = db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`,
    )
    .get(token, Date.now()) as { id: string; role: string } | undefined;
  if (!user) return null;
  if (getSetting("require_2fa") === "true" && !(user as any).authViaApiKey && !hasSecondFactor(user.id)) {
    return null;
  }
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as
    | Server
    | undefined;
  if (!server) return null;
  const access = accessFor(user, server);
  if (!can(access, "console.view")) return null;
  return { canView: true, canSend: can(access, "console.send") };
}

/** Called once at boot so we can attach the upgrade handler to the HTTP server. */
export function setWsServer(server: HttpServer) {
  wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Path: /api/servers/:id/console
    const groups = req.url?.match(/^\/api\/servers\/([\w-]+)\/console$/);
    if (!groups || !wss) {
      socket.destroy();
      return;
    }
    const serverId = groups[1];
    const access = authorizeSession(req, serverId);
    if (!access) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      pipeConsole(serverId, client, access.canSend).catch(() => client.close());
    });
  });
}

async function pipeConsole(serverId: string, client: WebSocket, canSend: boolean) {
  const server = db.prepare("SELECT * FROM servers WHERE id = ?").get(serverId) as
    | Server
    | undefined;
  if (!server) return client.close(1008, "not found");
  const nodeRow = db.prepare("SELECT * FROM nodes WHERE id = ?").get(server.node_id) as
    | Record<string, unknown>
    | undefined;
  if (!nodeRow) return client.close(1008, "node missing");
  const node = nodeFromRow(nodeRow as never);

  // nodeFromRow resolves the plaintext token from the encrypted column at runtime.
  const token = node.token;
  if (!token) return client.close(1008, "node token unavailable");
  const daemonUrl = `ws://${node.host}:${node.daemon_port}/v1/ws/${serverId}?token=${encodeURIComponent(token)}`;
  const daemon = new WebSocket(daemonUrl, { handshakeTimeout: 10_000 });

  daemon.on("open", () => {
    client.on("message", (data, isBinary) => {
      // Forward commands; the daemon filters/handles framing. Subusers without
      // console.send are view-only: their stdin frames are dropped here.
      if (!isBinary && canSend && daemon.readyState === WebSocket.OPEN) daemon.send(String(data));
    });
  });
  daemon.on("message", (data, isBinary) => {
    if (!isBinary && client.readyState === WebSocket.OPEN) client.send(String(data));
  });
  daemon.on("close", () => client.close());
  daemon.on("error", () => client.close(1002, "daemon error"));

  client.on("close", () => daemon.close());
  client.on("error", () => {
    daemon.close();
  });
}
