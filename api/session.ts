import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import "./queries/connection";
import { Users, toApi } from "@db/models";
import type { User } from "@db/schema";

const SECRET = process.env.SESSION_SECRET || "salwar-crm-session-secret-v1";
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/* ------------------------------ Passwords --------------------------------- */

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/* -------------------------------- Tokens ---------------------------------- */

function sign(payloadB64: string): string {
  return createHmac("sha256", SECRET).update(payloadB64).digest("base64url");
}

export function createToken(userId: number): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, exp: Date.now() + TOKEN_TTL_MS }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifyToken(token: string): number | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || sign(payload) !== sig) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof data.uid !== "number" || data.exp < Date.now()) return null;
    return data.uid;
  } catch {
    return null;
  }
}

export async function getUserFromRequest(req: Request): Promise<User | undefined> {
  const header = req.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return undefined;
  const userId = verifyToken(header.slice(7));
  if (!userId) return undefined;
  const doc = await Users.findById(userId).lean();
  if (!doc || doc.status !== "active") return undefined;
  return toApi<User>(doc);
}
