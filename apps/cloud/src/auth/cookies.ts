/**
 * Cookies for the headless WorkOS auth flow.
 *
 * - SESSION_COOKIE holds the WorkOS sealed session (sealed by the SDK with WORKOS_COOKIE_PASSWORD).
 * - PENDING_COOKIE, OAUTH_COOKIE and DEV_SESSION_COOKIE hold our own small, short-lived state,
 *   sealed here with AES-GCM under a key derived from the same password.
 *
 * Flags match the previous (Better Auth) cookies: HttpOnly, SameSite=Lax, Path=/, Secure on https. The web app
 * calls the API cross-origin with credentials (CORS allowlist from WEB_ORIGIN).
 */
export const SESSION_COOKIE = "agent-mesh.session";
export const PENDING_COOKIE = "agent-mesh.pending";
export const OAUTH_COOKIE = "agent-mesh.oauth";
export const DEV_SESSION_COOKIE = "agent-mesh.dev-session";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function keyFor(password: string, purpose: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`${purpose}\u0000${password}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * Encrypts `data` with an expiry. `padTo` pads the plaintext to a fixed length so the sealed
 * value's size does not reveal which fields were present.
 */
export async function seal(
  password: string,
  purpose: string,
  data: Record<string, unknown>,
  ttlSeconds: number,
  padTo = 0,
): Promise<string> {
  let plain = JSON.stringify({ ...data, exp: Date.now() + ttlSeconds * 1000 });
  if (plain.length < padTo) plain = plain.padEnd(padTo, " ");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(password, purpose), enc.encode(plain)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toBase64Url(out);
}

/** Decrypts a value from `seal`; null when missing, tampered with, sealed for another purpose, or expired. */
export async function unseal<T extends Record<string, unknown>>(
  password: string,
  purpose: string,
  value: string | undefined,
): Promise<T | null> {
  if (!value) return null;
  try {
    const bytes = fromBase64Url(value);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      await keyFor(password, purpose),
      bytes.slice(12),
    );
    const data = JSON.parse(dec.decode(plain)) as T & { exp?: number };
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function serializeCookie(
  request: Request,
  name: string,
  value: string,
  maxAgeSeconds?: number,
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (new URL(request.url).protocol === "https:") parts.push("Secure");
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  return parts.join("; ");
}

export function clearCookie(request: Request, name: string): string {
  return serializeCookie(request, name, "", 0);
}
