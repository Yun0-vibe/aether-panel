import crypto from "node:crypto";
import { getSetting } from "./db.js";
import { eventMatches } from "./webhook-match.js";

/**
 * Outbound webhooks. Every activity-log entry can be mirrored to an HTTP
 * endpoint with an HMAC-SHA256 signature, Pterodactyl-style. Delivery is
 * fire-and-forget so audit logging never slows a request down.
 */

export interface WebhookConfig {
  url: string;
  secret: string;
  events: string;
  configured: boolean;
}

export const DEFAULT_EVENTS = "server.*,backup.*,user.*,node.*,admin.*";

export function webhookConfig(): WebhookConfig {
  const url = getSetting("webhook_url").trim();
  return {
    url,
    secret: getSetting("webhook_secret"),
    events: getSetting("webhook_events") || DEFAULT_EVENTS,
    configured: /^https?:\/\//i.test(url),
  };
}

export const webhookEnabled = (): boolean => webhookConfig().configured;

function signature(secret: string, body: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

async function deliver(cfg: WebhookConfig, event: string, data: unknown): Promise<{ status: number; body: string }> {
  const body = JSON.stringify({
    event,
    at: new Date().toISOString(),
    data,
  });
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "aether-panel-webhook",
      "X-Aether-Event": event,
      "X-Aether-Signature": signature(cfg.secret, body),
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`webhook returned ${res.status}: ${text.slice(0, 200)}`);
  return { status: res.status, body: text.slice(0, 200) };
}

/** Called for every activity-log entry. Never throws. */
export function notifyWebhook(
  action: string,
  data: { target?: string; detail?: unknown; user?: string; ip?: string; at?: number },
): void {
  try {
    const cfg = webhookConfig();
    if (!cfg.configured || !eventMatches(action, cfg.events)) return;
    void deliver(cfg, action, data).catch(() => undefined);
  } catch {
    /* notifications must never break the caller */
  }
}

/** Send an event explicitly, ignoring the event filter (used by heartbeats). */
export async function sendWebhook(event: string, data: unknown): Promise<{ status: number; body: string }> {
  const cfg = webhookConfig();
  if (!cfg.configured) throw new Error("Webhook URL is not configured");
  return deliver(cfg, event, data);
}

/** Admin "send test" button — awaited and reports failures. */
export async function testWebhook(): Promise<{ status: number; body: string }> {
  const cfg = webhookConfig();
  if (!cfg.configured) throw new Error("Webhook URL is not configured");
  return deliver(cfg, "webhook.test", { message: "Aether Panel test event" });
}
