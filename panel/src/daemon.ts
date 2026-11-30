import { db, signScopedToken, type Node, type Server } from "./db.js";

const TIMEOUT = 15_000;
/** Status polling must fail fast — an offline node must not freeze the dashboard. */
const STATUS_TIMEOUT = 3_000;

/** Narrowest scope that can serve a daemon request. Mirrors daemon/scope.go. */
function scopesFor(path: string, method: string): string[] {
  if (path.startsWith("/v1/files/")) return [method === "GET" ? "files:read" : "files:write"];
  if (path.startsWith("/v1/backups/")) return [method === "GET" ? "backups:read" : "backups:write"];
  if (path.startsWith("/v1/ws/")) return ["console"];
  if (path.startsWith("/v1/servers/") && path.endsWith("/databases")) return ["databases"];
  if (path.startsWith("/v1/servers/") && (path.endsWith("/export") || path.endsWith("/import"))) return ["transfer"];
  if (path.startsWith("/v1/servers/") && method === "GET") return ["read"];
  return ["write"];
}

/** Bearer header for a daemon call: scoped when AETHER_SCOPED_TOKENS=true. */
export function daemonAuthHeader(node: Node, path: string, method = "GET"): string {
  if (String(process.env.AETHER_SCOPED_TOKENS ?? "").toLowerCase() !== "true") {
    return `Bearer ${node.token}`;
  }
  return `Bearer ${signScopedToken(node.id, scopesFor(path, method))}`;
}

export function daemonBase(node: Node) {
  // A host that is already a full URL (e.g. a Codespace forward like
  // https://<name>-8080.app.github.dev) is used verbatim — no port appended.
  if (/^https?:\/\//i.test(node.host)) return node.host;
  return `http://${node.host}:${node.daemon_port}`;
}

export async function daemonFetch(
  node: Node,
  path: string,
  init: RequestInit = {},
  timeoutMs: number = TIMEOUT,
): Promise<Response> {
  return fetch(daemonBase(node) + path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: daemonAuthHeader(node, path, init.method ?? "GET"),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** Long-running daemon work (transfers, restores) gets a much larger cap. */
export function daemonFetchLong(
  node: Node,
  path: string,
  init: RequestInit = {},
  timeoutMs = 900_000,
): Promise<Response> {
  return daemonFetch(node, path, init, timeoutMs);
}

export function specFromServer(s: Server) {
  let ports: Array<{ port: number; protocol: string }> = [];
  try {
    const parsed = JSON.parse(s.ports || "[]");
    if (Array.isArray(parsed) && parsed.length) ports = parsed;
  } catch {
    /* fall back to legacy single-port spec */
  }
  const egg = s.egg_id
    ? (db
        .prepare("SELECT install_image, install_script, startup_detect FROM eggs WHERE id = ?")
        .get(s.egg_id) as { install_image: string | null; install_script: string | null; startup_detect: string | null } | undefined)
    : undefined;
  return {
    id: s.id,
    name: s.name,
    image: s.image,
    env: JSON.parse(s.env || "{}"),
    ports,
    hostPort: ports.length ? undefined : s.port ?? undefined,
    memoryMB: s.memory_mb ?? undefined,
    cpus: s.cpus ?? undefined,
    command: s.command ?? undefined,
    suspended: Boolean(s.suspended),
    diskLimitMB: s.disk_limit_mb ?? 0,
    installImage: egg?.install_image || undefined,
    installScript: egg?.install_script || undefined,
    startupDetect: egg?.startup_detect || undefined,
    networkMode: s.network_mode || undefined,
  };
}

// Fetch live statuses for a set of servers, tolerating dead nodes.
export async function statuses(
  nodes: Map<string, Node>,
  list: Server[],
): Promise<Map<string, string>> {
  const out = await Promise.all(
    list.map(async (s) => {
      const node = nodes.get(s.node_id);
      if (!node) return [s.id, "no-node"] as const;
      try {
        const res = await daemonFetch(node, `/v1/servers/${s.id}`, {}, STATUS_TIMEOUT);
        if (!res.ok) return [s.id, "unknown"] as const;
        const data = (await res.json()) as { server?: { status?: string } };
        return [s.id, data.server?.status ?? "unknown"] as const;
      } catch {
        return [s.id, "node-offline"] as const;
      }
    }),
  );
  return new Map(out);
}
