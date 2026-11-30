import { db, getSetting, nodeFromRow, type Node, type NodeRow } from "./db.js";
import { daemonFetch } from "./daemon.js";
import { sendWebhook } from "./webhooks.js";

/**
 * Periodic "I'm alive" webhook. The receiver knows the panel is online while
 * these arrive; a missed interval means the panel is offline. Node health is
 * included only for nodes whose heartbeat switch is enabled.
 */

export interface HeartbeatConfig {
  enabled: boolean;
  minutes: number;
}

export function heartbeatConfig(): HeartbeatConfig {
  const raw = Number(getSetting("heartbeat_minutes"));
  return {
    enabled: getSetting("heartbeat_enabled") === "true",
    minutes: Number.isFinite(raw) && raw >= 2 && raw <= 5 ? Math.round(raw) : 3,
  };
}

export function saveHeartbeatConfig(patch: Partial<HeartbeatConfig>): HeartbeatConfig {
  if (patch.enabled !== undefined) {
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('heartbeat_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(Boolean(patch.enabled)));
  }
  if (patch.minutes !== undefined) {
    const minutes = Math.min(5, Math.max(2, Math.round(Number(patch.minutes) || 3)));
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('heartbeat_minutes', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(String(minutes));
  }
  return heartbeatConfig();
}

const startedAt = Date.now();

export async function sendHeartbeat(status: "online" | "offline" = "online"): Promise<void> {
  const cfg = heartbeatConfig();
  if (!cfg.enabled) return;

  const rows = db.prepare("SELECT * FROM nodes WHERE heartbeat_enabled = 1 ORDER BY created_at").all() as NodeRow[];
  const hidden = (db.prepare("SELECT COUNT(*) AS c FROM nodes WHERE heartbeat_enabled = 0").get() as { c: number }).c;
  const nodes = rows.map(nodeFromRow);
  const counts = new Map(
    (db.prepare("SELECT node_id, COUNT(*) AS c FROM servers GROUP BY node_id").all() as Array<{ node_id: string; c: number }>).map((r) => [r.node_id, r.c]),
  );

  const reported = await Promise.all(
    nodes.map(async (node: Node) => {
      let online = false;
      let version: string | null = null;
      try {
        const res = await daemonFetch(node, "/healthz", {}, 3_000);
        online = res.ok;
        if (online) version = (await res.text()).slice(0, 120);
      } catch {
        /* offline node */
      }
      return {
        id: node.id,
        name: node.name,
        host: node.host,
        online,
        version,
        serverCount: counts.get(node.id) ?? 0,
      };
    }),
  );

  await sendWebhook("panel.heartbeat", {
    status,
    at: new Date().toISOString(),
    panel: {
      status,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      instance: process.env.AETHER_HA_INSTANCE || "default",
      pid: process.pid,
    },
    nodes: reported,
    summary: {
      reported: reported.length,
      online: reported.filter((n) => n.online).length,
      offline: reported.filter((n) => !n.online).length,
      hidden,
    },
  });
}
