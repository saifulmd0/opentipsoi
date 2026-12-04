import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { sessions, users, type Role } from "../db/schema.js";

export const SESSION_COOKIE = "ot_session";
export const SESSION_DAYS = 30;

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  /** Employee portal accounts: whose portal this is. */
  employeeId?: number | null;
  /** Two-step sign-in is on. */
  twoFactor?: boolean;
  /** True for the ADMIN_API_TOKEN service key or an integration API key rather than a person. */
  isApiKey?: boolean;
  /** Integration API keys: the key's id. */
  apiKeyId?: number;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(db: Database, userId: number, meta: { ip?: string; userAgent?: string }) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent?.slice(0, 300) ?? null,
  });
  return { token, expiresAt };
}

/** The signed-in user for a cookie value, or null. Extends the session while it is in use. */
export async function resolveSession(db: Database, token: string): Promise<AuthUser | null> {
  if (!token || token.length > 100) return null;
  const id = hashToken(token);
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1);
  if (!row || !row.user.active) return null;
  // Sliding expiry, written at most once an hour per session.
  if (Date.now() - row.session.lastSeenAt.getTime() > 3_600_000) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) })
      .where(eq(sessions.id, id));
  }
  const { id: userId, email, name, role, mustChangePassword, employeeId, totpSecret } = row.user;
  return { id: userId, email, name, role, mustChangePassword, employeeId, twoFactor: !!totpSecret };
}

export async function deleteSession(db: Database, token: string) {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Sign a user out everywhere (password change, deactivation). */
export async function deleteUserSessions(db: Database, userId: number, exceptToken?: string) {
  await db
    .delete(sessions)
    .where(exceptToken ? and(eq(sessions.userId, userId), ne(sessions.id, hashToken(exceptToken))) : eq(sessions.userId, userId));
}

export async function purgeExpiredSessions(db: Database) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
