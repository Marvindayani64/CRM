import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "crypto";
import { env } from "./env";

/**
 * Symmetric encryption for secrets held at rest (currently Shopify Admin API
 * access tokens).
 *
 * AES-256-GCM with a random 12-byte IV per value and the authentication tag
 * stored alongside, so a tampered ciphertext fails to decrypt rather than
 * yielding garbage. The key is derived from `APP_SECRET` via scrypt.
 *
 * Ciphertext format: `v1:<iv>:<tag>:<data>`, all base64url. The version prefix
 * exists so the scheme can be rotated without ambiguity.
 */

const VERSION = "v1";
const IV_BYTES = 12;
/** Fixed salt: the derived key must be reproducible across restarts. */
const KEY_SALT = "salwar-crm/secret-encryption/v1";

let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  const secret = env.appSecret;
  if (!secret) {
    throw new Error(
      "APP_SECRET is not set — it is required to encrypt stored credentials. Add it to your .env file.",
    );
  }
  cachedKey = scryptSync(secret, KEY_SALT, 32);
  return cachedKey;
}

/** Encrypt a secret for storage. Never store the plaintext alongside it. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    data.toString("base64url"),
  ].join(":");
}

/**
 * Decrypt a value produced by `encryptSecret`.
 *
 * Throws if the value is malformed, was encrypted under a different
 * `APP_SECRET`, or has been tampered with. The thrown message never contains
 * any part of the plaintext or the ciphertext.
 */
export function decryptSecret(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Stored credential is not in the expected format");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(
      "Stored credential could not be decrypted — it may have been encrypted with a different APP_SECRET",
    );
  }
}

/**
 * The only representation of a token that may reach the browser: a fixed
 * prefix plus the last four characters, e.g. `shpat_••••a1b2`.
 */
export function maskSecret(plaintext: string): string {
  const tail = plaintext.slice(-4);
  return `shpat_••••${tail}`;
}

/**
 * The only representation of a login email that may reach the browser. Keeps
 * the first two characters and the domain so an admin can tell which account is
 * configured — `api@example.com` → `ap••••@example.com` — without publishing
 * half a credential pair.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  const local = email.slice(0, at);
  const domain = email.slice(at);
  return `${local.slice(0, 2)}••••${domain}`;
}
