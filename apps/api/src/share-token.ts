import { createHmac, timingSafeEqual } from "node:crypto";
import { settingsKey } from "@veyso/database";
import { SigningKeyError } from "./download-link.js";

const KEY_BYTES = 32;

/**
 * The key gate tokens are signed with: derived from the settings key under its
 * own label, so it is never the zip links' key. Fails closed, as that one does.
 */
function signingKey(): Buffer {
  const secret = settingsKey();
  if (secret.length !== KEY_BYTES) throw new SigningKeyError();
  return createHmac("sha256", secret).update("veyso:share-lead").digest();
}

const signature = (slug: string, leadId: string): string =>
  createHmac("sha256", signingKey()).update(`${slug}:${leadId}`).digest("base64url");

/** What a viewer who gave their email holds. The slug is signed in, so a new link ends every old token. */
export function signLeadToken(slug: string, leadId: string): string {
  return `${leadId}.${signature(slug, leadId)}`;
}

/** The lead id, or null for anything that is not a token for this slug. */
export function verifyLeadToken(slug: string, token: string | undefined | null): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const leadId = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(signature(slug, leadId));
  return given.length === expected.length && timingSafeEqual(given, expected) ? leadId : null;
}
