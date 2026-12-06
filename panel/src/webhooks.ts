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

/** Discord webhook URLs expect Discord's own payload shape, not ours. */
function isDiscordWebhook(url: string): boolean {
  return /^https:\/\/(?:discord|discordapp|ptb\.discord|canary\.discord)\.com\/api\/webhooks\//i.test(url);
}

function discordPayload(event: string, data: unknown): Record<string, unknown> {
  const d = (data ?? {}) as Record<string, unknown>;
  const fields: Array<{ name: string; value: string; inline?: boolean }> = [];
  for (const key of ["target", "user", "ip"] as const) {
    if (d[key]) fields.push({ name: key[0].toUpperCase() + key.slice(1), value: String(d[key]).slice(0, 1024), inline: true });
  }
  let description: string | undefined;
  if (d.detail !== undefined) {
    try {
      description = "```json\n" + JSON.stringify(d.detail, null, 2).slice(0, 3800) + "\n```";
    } catch {
      description = String(d.detail).slice(0, 3800);
    }
  }
  return {
    username: "Aether Panel",
    embeds: [
      {
        title: event.slice(0, 256),
        color: 0x4f9bed,
        description,
        fields: fields.slice(0, 25),
        footer: { text: "Aether Panel" },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function deliver(cfg: WebhookConfig, event: string, data: unknown): Promise<{ status: number; body: string }> {
  const discord = isDiscordWebhook(cfg.url);
  const body = JSON.stringify(
    discord ? discordPayload(event, data) : { event, at: new Date().toISOString(), data },
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "aether-panel-webhook",
    "X-Aether-Event": event,
  };
  // Discord does not verify our HMAC; keep the signature for generic endpoints.
  if (!discord) headers["X-Aether-Signature"] = signature(cfg.secret, body);
  const res = await fetch(cfg.url, {
    method: "POST",
    headers,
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
