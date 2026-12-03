import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveConfiguredPath } from "@veyso/media";

/**
 * Encryption for the provider keys held in the database.
 *
 * The threat model is narrow and worth stating, because encryption invites the
 * assumption that more is covered than is. Anyone who can run code on this
 * machine can read the key file and decrypt everything — that is not defended
 * against, and cannot be by a program that must use the secrets itself. What
 * this stops is the ordinary way a database escapes: a pg_dump in a backup
 * bucket, a copied volume, a psql session on a shared screen. In all of those
 * the ciphertext travels and the key does not.
 *
 * AES-256-GCM, so tampering is detected rather than decrypted into nonsense.
 */
const ALGORITHM = "aes-256-gcm";
const PREFIX = "v1";

/**
 * Resolves the encryption key, generating one on first use.
 *
 * `SETTINGS_SECRET` wins when set — that is what a real deployment should do,
 * where the key belongs in the secret manager and not on the disk beside the
 * data it protects. When it is absent a key is generated once and written to
 * the storage directory with 0600, because the alternative is refusing to save
 * an API key until the user has read a paragraph about key management, and
 * that trade is wrong for something people run on a laptop.
 *
 * It lives under the storage path deliberately: that directory is already the
 * one thing a deployment is told to persist and back up, so the key survives
 * exactly as long as the data it decrypts.
 */
let cached: Buffer | null = null;

export function settingsKey(): Buffer {
  if (cached) return cached;

  const fromEnv = process.env.SETTINGS_SECRET?.trim();
  if (fromEnv) {
    // Any length in, 32 bytes out, so a human-typed passphrase works. This is
    // not a password hash: the input is a machine secret rather than something
    // guessable, so it needs a length fit and no work factor.
    cached = createHash("sha256").update(fromEnv).digest();
    return cached;
  }

  const path = keyFilePath();
  if (existsSync(path)) {
    const stored = readFileSync(path, "utf8").trim();
    if (stored.length >= 64) {
      cached = Buffer.from(stored.slice(0, 64), "hex");
      return cached;
    }
  }

  const generated = randomBytes(32);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, generated.toString("hex"), { mode: 0o600 });
  // Set explicitly as well: an existing umask can widen the mode above.
  chmodSync(path, 0o600);
  console.warn(
    `[settings] generated a new encryption key at ${path}. Back it up with the database, ` +
      `or set SETTINGS_SECRET to manage it yourself. Losing it means re-entering your API keys.`,
  );
  cached = generated;
  return cached;
}

/**
 * Where the key file lives.
 *
 * Resolved through the same helper the storage layer uses, and that is the
 * whole point. This used to resolve the configured path against `process.cwd()`
 * — but the API runs from `apps/api` and the worker from `apps/worker`, so a
 * relative `LOCAL_STORAGE_PATH` pointed each process at a different file. Each
 * then generated its own key on first use, and a key saved by one could not be
 * read by the other: the settings silently reverted to "unset" on restart.
 */
function keyFilePath(): string {
  const configured = process.env.LOCAL_STORAGE_PATH ?? "./storage";
  return resolveConfiguredPath(join(configured, ".settings-key"));
}

/** `v1:iv:tag:ciphertext`, all base64url. Self-describing so the scheme can change. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, settingsKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(":");
}

/**
 * Returns null rather than throwing when a value cannot be read.
 *
 * A rotated or lost key must not take the whole application down — it should
 * behave as though the key were never set, fall back to the environment, and
 * let the settings page say the value needs re-entering. Throwing here would
 * turn a recoverable configuration problem into a crash loop on every request.
 */
export function decryptSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  const parts = value.split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;

  try {
    const decipher = createDecipheriv(ALGORITHM, settingsKey(), Buffer.from(parts[1], "base64url"));
    decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * What a key looks like in the interface: enough to recognise which key it is,
 * never enough to use. Short values are hidden entirely rather than
 * substantially revealed.
 */
export function maskSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.length <= 12) return "••••••••";
  return `${value.slice(0, 3)}…${value.slice(-4)}`;
}

/** Exported for tests, which must not touch the real key file. */
export function resetSettingsKeyCache(): void {
  cached = null;
}
