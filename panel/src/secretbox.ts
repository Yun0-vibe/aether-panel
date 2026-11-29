import crypto from "node:crypto";

/**
 * AES-256-GCM "secretbox": symmetric encryption used to keep node daemon
 * tokens out of plaintext in the SQLite file. The key comes from
 * AETHER_SECRET (env) or an auto-generated value persisted in the settings
 * table — see db.ts. Format: base64(iv[12] + tag[16] + ciphertext).
 */

export function deriveKey(secret: string): Buffer {
  // scrypt keeps a low-entropy admin secret from being brute-forceable.
  return crypto.scryptSync(secret, "aether-node-token", 32);
}

export function encrypt(key: Buffer, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64");
}

export function decrypt(key: Buffer, blob: string): string {
  try {
    const raw = Buffer.from(blob, "base64");
    if (raw.length <= 28) return "";
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

/** Masked form for API responses — never leak the secret itself. */
export function tokenHint(plaintext: string): string {
  return plaintext.length > 4 ? `••••${plaintext.slice(-4)}` : "••••";
}
