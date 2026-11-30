import crypto from "node:crypto";
import { getSetting } from "./db.js";

/**
 * Minimal S3 client with AWS Signature V4 — no SDK. Works with AWS S3,
 * Cloudflare R2, Backblaze B2, MinIO and other S3-compatible stores.
 */

export interface S3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  prefix: string;
  pathStyle: boolean;
}

export interface S3Object {
  key: string;
  bid: string;
  size: number;
  lastModified: string;
}

export function s3Config(): S3Config | null {
  const bucket = getSetting("s3_bucket").trim();
  const accessKey = getSetting("s3_access_key").trim();
  const secretKey = getSetting("s3_secret_key").trim();
  if (!bucket || !accessKey || !secretKey) return null;
  const region = getSetting("s3_region").trim() || "us-east-1";
  const rawEndpoint = getSetting("s3_endpoint").trim() || `https://s3.${region}.amazonaws.com`;
  const endpoint = /^https?:\/\//i.test(rawEndpoint) ? rawEndpoint : `https://${rawEndpoint}`;
  let prefix = getSetting("s3_prefix").trim() || "aether/";
  prefix = prefix.replace(/^\/+/, "");
  if (!prefix.endsWith("/")) prefix += "/";
  return {
    endpoint: endpoint.replace(/\/+$/, ""),
    region,
    bucket,
    accessKey,
    secretKey,
    prefix,
    pathStyle: getSetting("s3_path_style") !== "false",
  };
}

export const s3Enabled = (): boolean => s3Config() !== null;

const sha256Hex = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) => crypto.createHmac("sha256", key).update(data, "utf8").digest();

const EMPTY_SHA = sha256Hex("");

/** AWS wants every byte except unreserved characters percent-encoded. */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKeyPath(key: string): string {
  return key.split("/").map(uriEncode).join("/");
}

interface Target {
  url: string;
  host: string;
  canonicalUri: string;
  canonicalQuery: string;
}

function target(cfg: S3Config, key: string, query: Record<string, string> = {}): Target {
  const url = new URL(cfg.endpoint);
  const basePath = url.pathname.replace(/\/+$/, "");
  const host = cfg.pathStyle
    ? url.host
    : `${cfg.bucket}.${url.host}`;
  const canonicalUri = cfg.pathStyle
    ? `${basePath}/${uriEncode(cfg.bucket)}${key ? "/" + encodeKeyPath(key) : ""}`
    : `${basePath}/${encodeKeyPath(key)}`;
  const entries = Object.entries(query).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = entries.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join("&");
  const fullUrl = `${url.protocol}//${host}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
  return { url: fullUrl, host, canonicalUri, canonicalQuery };
}

function sign(
  cfg: S3Config,
  method: string,
  t: Target,
  payloadHash: string,
  extraHeaders: Record<string, string> = {},
): Record<string, string> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);

  const headers: Record<string, string> = {
    host: t.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...extraHeaders,
  };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names
    .map((n) => {
      const original = Object.keys(headers).find((h) => h.toLowerCase() === n) as string;
      return `${n}:${String(headers[original]).trim()}\n`;
    })
    .join("");

  const canonicalRequest = [
    method,
    t.canonicalUri,
    t.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${cfg.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) out[k] = v;
  out.authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

export function s3ObjectKey(cfg: S3Config, serverId: string, bid: string): string {
  return `${cfg.prefix}${serverId}/${bid}.tar.gz`;
}

export function s3BackupId(cfg: S3Config, serverId: string, key: string): string | null {
  const base = `${cfg.prefix}${serverId}/`;
  if (!key.startsWith(base) || !key.endsWith(".tar.gz")) return null;
  const bid = key.slice(base.length, -".tar.gz".length);
  return bid && !bid.includes("/") ? bid : null;
}

export async function s3Put(key: string, body: Buffer, contentType = "application/gzip"): Promise<void> {
  const cfg = s3Config();
  if (!cfg) throw new Error("S3 is not configured");
  const t = target(cfg, key);
  const hash = sha256Hex(body);
  const headers = sign(cfg, "PUT", t, hash, { "content-type": contentType });
  const res = await fetch(t.url, {
    method: "PUT",
    headers,
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(15 * 60_000),
  });
  if (!res.ok) throw new Error(`S3 upload failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
}

export async function s3Get(key: string): Promise<Response> {
  const cfg = s3Config();
  if (!cfg) throw new Error("S3 is not configured");
  const t = target(cfg, key);
  const headers = sign(cfg, "GET", t, EMPTY_SHA);
  const res = await fetch(t.url, { method: "GET", headers, signal: AbortSignal.timeout(15 * 60_000) });
  if (!res.ok) throw new Error(`S3 download failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return res;
}

export async function s3Delete(key: string): Promise<void> {
  const cfg = s3Config();
  if (!cfg) throw new Error("S3 is not configured");
  const t = target(cfg, key);
  const headers = sign(cfg, "DELETE", t, EMPTY_SHA);
  const res = await fetch(t.url, { method: "DELETE", headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok && res.status !== 404) {
    throw new Error(`S3 delete failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
}

export async function s3List(serverId?: string): Promise<S3Object[]> {
  const cfg = s3Config();
  if (!cfg) throw new Error("S3 is not configured");
  const prefix = serverId ? `${cfg.prefix}${serverId}/` : cfg.prefix;
  const t = target(cfg, "", { "list-type": "2", "max-keys": "1000", prefix });
  const headers = sign(cfg, "GET", t, EMPTY_SHA);
  const res = await fetch(t.url, { headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`S3 list failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const xml = await res.text();
  const out: S3Object[] = [];
  const unescape = (s: string) =>
    s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = match[1];
    const key = unescape(/<Key>([\s\S]*?)<\/Key>/.exec(block)?.[1] ?? "");
    const size = Number(/<Size>([\s\S]*?)<\/Size>/.exec(block)?.[1] ?? 0);
    const lastModified = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block)?.[1] ?? "";
    const bid = serverId ? s3BackupId(cfg, serverId, key) : null;
    if (serverId && !bid) continue;
    out.push({ key, bid: bid ?? key, size, lastModified });
  }
  return out;
}

/** Used by the admin "test connection" button. */
export async function s3Test(): Promise<{ bucket: string; objects: number }> {
  const cfg = s3Config();
  if (!cfg) throw new Error("S3 is not configured");
  const objects = await s3List();
  return { bucket: cfg.bucket, objects: objects.length };
}
