import fs from "node:fs";
import path from "node:path";
import { db, dbFile, getSetting, setSetting } from "./db.js";
import { s3Enabled, s3Put } from "./s3.js";

/**
 * Point-in-time backups of the panel's own SQLite database. Uses SQLite's
 * online backup API so WAL pages are captured consistently while the panel is
 * running. Archives can optionally be copied to the configured S3 bucket.
 */

export interface DbBackupConfig {
  enabled: boolean;
  everyHours: number;
  keep: number;
  uploadToS3: boolean;
  dir: string;
  s3Configured: boolean;
}

export function backupDir(): string {
  return process.env.AETHER_DB_BACKUP_DIR || path.join(path.dirname(dbFile), "db-backups");
}

export function dbBackupConfig(): DbBackupConfig {
  return {
    enabled: getSetting("db_backup_enabled") === "true",
    everyHours: Math.max(1, Number(getSetting("db_backup_every_hours")) || 24),
    keep: Math.max(1, Number(getSetting("db_backup_keep")) || 7),
    uploadToS3: getSetting("db_backup_upload_s3") === "true",
    dir: backupDir(),
    s3Configured: s3Enabled(),
  };
}

export function saveDbBackupConfig(patch: Partial<Pick<DbBackupConfig, "enabled" | "everyHours" | "keep" | "uploadToS3">>): DbBackupConfig {
  if (patch.enabled !== undefined) setSetting("db_backup_enabled", String(Boolean(patch.enabled)));
  if (patch.everyHours !== undefined) setSetting("db_backup_every_hours", String(Math.max(1, Math.round(Number(patch.everyHours) || 24))));
  if (patch.keep !== undefined) setSetting("db_backup_keep", String(Math.max(1, Math.round(Number(patch.keep) || 7))));
  if (patch.uploadToS3 !== undefined) setSetting("db_backup_upload_s3", String(Boolean(patch.uploadToS3)));
  return dbBackupConfig();
}

export interface DbBackupResult {
  file: string;
  name: string;
  sizeBytes: number;
  createdAt: number;
  uploaded: boolean;
}

export async function backupDatabase(): Promise<DbBackupResult> {
  const cfg = dbBackupConfig();
  fs.mkdirSync(cfg.dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `aether-${stamp}.db`;
  const target = path.join(cfg.dir, name);
  await db.backup(target);
  const stat = fs.statSync(target);

  // Retention: remove the oldest archives beyond the configured cap.
  const files = fs.readdirSync(cfg.dir)
    .filter((f) => /^aether-.*\.db$/.test(f))
    .map((f) => ({ f, mtime: fs.statSync(path.join(cfg.dir, f)).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  for (const old of files.slice(0, Math.max(0, files.length - cfg.keep))) {
    try { fs.rmSync(path.join(cfg.dir, old.f), { force: true }); } catch { /* best effort */ }
  }

  let uploaded = false;
  if (cfg.uploadToS3 && s3Enabled()) {
    const bytes = fs.readFileSync(target);
    if (bytes.length <= 2 * 1024 * 1024 * 1024) {
      await s3Put(`system/aether-db/${name}`, bytes, "application/x-sqlite3");
      uploaded = true;
    }
  }
  return { file: target, name, sizeBytes: stat.size, createdAt: Date.now(), uploaded };
}

/** Called by the scheduler; returns the result or null when disabled/due-later. */
export async function scheduledBackup(): Promise<DbBackupResult | null> {
  const cfg = dbBackupConfig();
  if (!cfg.enabled) return null;
  const marker = path.join(cfg.dir, ".last-backup");
  try {
    const last = Number(fs.readFileSync(marker, "utf8").trim()) || 0;
    if (Date.now() - last < cfg.everyHours * 3_600_000) return null;
  } catch { /* no marker yet */ }
  const result = await backupDatabase();
  fs.writeFileSync(marker, String(result.createdAt));
  return result;
}
