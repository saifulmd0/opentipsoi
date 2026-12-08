import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, count, eq, sql } from "drizzle-orm";
import QRCode from "qrcode";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashPassword, passwordProblem, verifyPassword } from "../../auth/password.js";
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  resolveSession,
  SESSION_COOKIE,
  SESSION_DAYS,
  type AuthUser,
} from "../../auth/sessions.js";
import { LoginThrottle } from "../../auth/throttle.js";
import { newSecret, otpauthUri, verifyCode } from "../../auth/totp.js";
import { companySettings, employees, users } from "../../db/schema.js";
import { audit, currentUser, HttpError, type AppContext } from "../context.js";

/** Routes anyone may call. Everything else under /api needs a signed-in user or the API key. */
const PUBLIC = new Set(["/api/auth/status", "/api/auth/login", "/api/auth/login/code", "/api/auth/setup"]);
/** Routes a user who must change their password may still use. */
const PASSWORD_CHANGE_ALLOWED = new Set(["/api/auth/status", "/api/auth/logout", "/api/auth/password"]);
/** Routes a staff member who must turn on two-step sign-in may still use. */
const TWO_FACTOR_SETUP_ALLOWED = new Set([...PASSWORD_CHANGE_ALLOWED, "/api/auth/2fa/setup", "/api/auth/2fa/enable"]);

/**
 * Requests that change something must carry this header. Browsers only let a page
 * set it on same-site requests, which blocks cross-site request forgery.
 */
export const CSRF_HEADER = "x-opentipsoi";

const email = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address.")
  .max(200);

const setupBody = z.object({
  setupKey: z.string().min(1),
  company: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  email,
  password: z.string(),
});

/** Staff sign in with their email; employees with their email or employee number. */
const loginBody = z.object({ email: z.string().trim().toLowerCase().min(1, "Enter your email or employee number.").max(200), password: z.string().max(200) });
const codeBody = z.object({ ticket: z.string().min(10).max(100), code: z.string().trim().max(10) });
const passwordBody = z.object({ current: z.string().max(200), next: z.string() });
const emailBody = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
  password: z.string().max(200),
});

function sameSecret(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function publicUser(u: AuthUser) {
  const { id, email, name, role, mustChangePassword } = u;
  // Portal accounts without an email get a placeholder address that is never shown.
  return { id, email: email.endsWith(".invalid") ? null : email, name, role, mustChangePassword, employeeId: u.employeeId ?? null, twoFactor: !!u.twoFactor };
}

/** Placeholder address for an employee portal account without an email. Never used to send mail. */
export const portalAddress = (employeeId: number) => `employee-${employeeId}@portal.invalid`;

/** Password checked, waiting for the authenticator code. */
interface Pending {
  userId: number;
  /** What they signed in with, so wrong codes count toward the same lockout as wrong passwords. */
  login: string;
  expires: number;
  tries: number;
}

// Compared against when the email is unknown, so timing does not reveal which emails exist.
const DUMMY_HASH = hashPassword("not-a-real-password-placeholder");

export function registerAuth(app: FastifyInstance, ctx: AppContext) {
  const throttle = new LoginThrottle();
  const { db } = ctx;
  const pendingCodes = new Map<string, Pending>();
  /** New 2FA secrets waiting to be confirmed with a first code. */
  const pendingSecrets = new Map<number, { secret: string; expires: number }>();
  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of pendingCodes) if (v.expires < now) pendingCodes.delete(k);
    for (const [k, v] of pendingSecrets) if (v.expires < now) pendingSecrets.delete(k);
  };

  async function startSession(req: FastifyRequest, reply: FastifyReply, user: typeof users.$inferSelect) {
    const { token } = await createSession(db, user.id, { ip: req.ip, userAgent: req.headers["user-agent"] });
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    setCookie(req, reply, token);
    return { user: publicUser({ ...user, twoFactor: !!user.totpSecret }) };
  }

  app.decorateRequest("user", null);
  app.decorateRequest("sessionToken", null);

  app.addHook("onRequest", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    const path = req.url.split("?")[0]!;

    const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : null;
    if (bearer && sameSecret(bearer, ctx.adminToken)) {
      req.user = { id: 0, email: "api-key", name: "API key", role: "owner", mustChangePassword: false, isApiKey: true, employeeId: null };
      return;
    }

    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      req.user = await resolveSession(db, token);
      req.sessionToken = req.user ? token : null;
      if (req.user && !["GET", "HEAD"].includes(req.method) && req.headers[CSRF_HEADER] !== "1") {
        return reply.code(403).send({ error: "Missing request header.", code: "csrf" });
      }
    }

    if (PUBLIC.has(path)) return;
    if (!req.user) return reply.code(401).send({ error: "Sign in first.", code: "signed_out" });
    if (req.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(path)) {
      return reply.code(403).send({ error: "Choose a new password first.", code: "password_change_required" });
    }
    if (!req.user.isApiKey && req.user.role !== "employee" && !req.user.twoFactor && !TWO_FACTOR_SETUP_ALLOWED.has(path)) {
      const [company] = await db.select({ require: companySettings.requireStaffTwoFactor }).from(companySettings).limit(1);
      if (company?.require) return reply.code(403).send({ error: "Turn on two-step sign-in first.", code: "two_factor_required" });
    }
  });

  const setCookie = (req: FastifyRequest, reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: req.protocol === "https",
      maxAge: SESSION_DAYS * 86_400,
    });

  app.get("/api/auth/status", async (req) => {
    const [{ n }] = (await db.select({ n: count() }).from(users)) as [{ n: number }];
    const [company] = await db.select().from(companySettings).limit(1);
    return {
      needsSetup: n === 0,
      user: req.user ? publicUser(req.user) : null,
      company: { name: company?.name ?? "My company", timeZone: company?.timeZone ?? "Asia/Dhaka", timeFormat: company?.timeFormat ?? "12h" },
      // Staff without two-step sign-in must set it up before anything else.
      twoFactorRequired: !!req.user && !req.user.isApiKey && req.user.role !== "employee" && !req.user.twoFactor && !!company?.requireStaffTwoFactor,
    };
  });

  /** First run: create the owner account. Needs the setup key (ADMIN_API_TOKEN) so a stranger cannot claim a new install. */
  app.post("/api/auth/setup", async (req, reply) => {
    const body = setupBody.parse(req.body);
    if (!sameSecret(body.setupKey, ctx.adminToken)) throw new HttpError(403, "That setup key is not right. It is ADMIN_API_TOKEN in the server's settings.");
    const problem = passwordProblem(body.password);
    if (problem) throw new HttpError(400, problem);

    const created = await db.transaction(async (tx) => {
      const [{ n }] = (await tx.select({ n: count() }).from(users)) as [{ n: number }];
      if (n > 0) throw new HttpError(409, "This server is already set up. Sign in instead.");
      await tx.update(companySettings).set({ name: body.company, updatedAt: new Date() });
      const [user] = await tx
        .insert(users)
        .values({ email: body.email, name: body.name, role: "owner", passwordHash: await hashPassword(body.password) })
        .returning();
      return user!;
    });

    const { token } = await createSession(db, created.id, { ip: req.ip, userAgent: req.headers["user-agent"] });
    setCookie(req, reply, token);
    const authUser: AuthUser = { id: created.id, email: created.email, name: created.name, role: "owner", mustChangePassword: false };
    await audit(ctx, authUser, "setup", "company", 1, { company: body.company });
    return { user: publicUser(authUser) };
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = loginBody.parse(req.body);
    const wait = throttle.retryAfter(req.ip, body.email);
    if (wait > 0) {
      reply.header("retry-after", String(wait));
      throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minutes.`);
    }
    let [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!user && !body.email.includes("@")) {
      // An employee number: find that employee's portal account.
      const [row] = await db
        .select({ user: users })
        .from(users)
        .innerJoin(employees, eq(employees.id, users.employeeId))
        .where(and(eq(users.role, "employee"), sql`lower(${employees.code}) = ${body.email}`))
        .limit(1);
      user = row?.user;
    }
    const ok = await verifyPassword(body.password, user?.passwordHash ?? (await DUMMY_HASH));
    if (!user || !ok || !user.active) {
      throttle.fail(req.ip, body.email);
      throw new HttpError(401, "Those sign-in details do not match an active account.");
    }
    if (user.totpSecret) {
      // The failure count is cleared only once the code is right too.
      sweep();
      const ticket = randomBytes(24).toString("base64url");
      pendingCodes.set(ticket, { userId: user.id, login: body.email, expires: Date.now() + 5 * 60_000, tries: 0 });
      return { twoFactor: true, ticket };
    }
    throttle.succeed(req.ip, body.email);
    return startSession(req, reply, user);
  });

  /** Second step: the six-digit code from the authenticator app. */
  app.post("/api/auth/login/code", async (req, reply) => {
    const body = codeBody.parse(req.body);
    const pending = pendingCodes.get(body.ticket);
    if (!pending || pending.expires < Date.now()) {
      pendingCodes.delete(body.ticket);
      throw new HttpError(401, "That took too long. Sign in again.", "ticket_expired");
    }
    const wait = throttle.retryAfter(req.ip, pending.login);
    if (wait > 0) {
      pendingCodes.delete(body.ticket);
      reply.header("retry-after", String(wait));
      throw new HttpError(429, `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minutes.`);
    }
    const [user] = await db.select().from(users).where(eq(users.id, pending.userId)).limit(1);
    const step = user?.totpSecret ? verifyCode(user.totpSecret, body.code, user.totpLastStep) : null;
    if (!user || !user.active || step === null) {
      // Wrong codes lock the account out like wrong passwords, so a known password does not allow endless guessing.
      throttle.fail(req.ip, pending.login);
      pending.tries++;
      if (pending.tries >= 5) {
        pendingCodes.delete(body.ticket);
        throw new HttpError(401, "Too many wrong codes. Sign in again.", "ticket_expired");
      }
      throw new HttpError(401, "That code is not right. Use the newest code from your authenticator app.");
    }
    pendingCodes.delete(body.ticket);
    throttle.succeed(req.ip, pending.login);
    await db.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
    return startSession(req, reply, user);
  });

  /** Start turning on two-step sign-in: a new secret and its QR code, confirmed with a first code. */
  app.post("/api/auth/2fa/setup", async (req) => {
    const me = currentUser(req);
    if (me.isApiKey) throw new HttpError(400, "The API key cannot use two-step sign-in.");
    sweep();
    const secret = newSecret();
    pendingSecrets.set(me.id, { secret, expires: Date.now() + 15 * 60_000 });
    const [company] = await db.select({ name: companySettings.name }).from(companySettings).limit(1);
    const uri = otpauthUri(secret, me.email.endsWith(".invalid") ? me.name : me.email, `OpenTipsoi ${company?.name ?? ""}`.trim());
    const qr = await QRCode.toString(uri, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { secret, uri, qr };
  });

  app.post("/api/auth/2fa/enable", async (req) => {
    const me = currentUser(req);
    const body = z.object({ code: z.string().trim().max(10) }).parse(req.body);
    const pending = pendingSecrets.get(me.id);
    if (!pending || pending.expires < Date.now()) throw new HttpError(400, "Start again: the setup expired.");
    const step = verifyCode(pending.secret, body.code, null);
    if (step === null) throw new HttpError(400, "That code is not right. Check the phone's time is correct and try the newest code.");
    pendingSecrets.delete(me.id);
    await db.update(users).set({ totpSecret: pending.secret, totpLastStep: step }).where(eq(users.id, me.id));
    // Other browsers were signed in with only a password: sign them out.
    await deleteUserSessions(db, me.id, req.sessionToken ?? undefined);
    await audit(ctx, me, "2fa.enable", "user", me.id);
    return { ok: true };
  });

  app.post("/api/auth/2fa/disable", async (req) => {
    const me = currentUser(req);
    const body = z.object({ password: z.string().max(200) }).parse(req.body);
    const [row] = await db.select().from(users).where(eq(users.id, me.id)).limit(1);
    if (!row || !(await verifyPassword(body.password, row.passwordHash))) throw new HttpError(400, "Your password is not right.");
    await db.update(users).set({ totpSecret: null, totpLastStep: null }).where(eq(users.id, me.id));
    await audit(ctx, me, "2fa.disable", "user", me.id);
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.sessionToken) await deleteSession(db, req.sessionToken);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  /** Change my own sign-in email. Needs the current password, like a password change. */
  app.post("/api/auth/email", async (req) => {
    const me = currentUser(req);
    if (me.isApiKey) throw new HttpError(400, "The API key has no email.");
    const body = emailBody.parse(req.body);
    const [row] = await db.select().from(users).where(eq(users.id, me.id)).limit(1);
    if (!row || !(await verifyPassword(body.password, row.passwordHash))) throw new HttpError(400, "Your password is not right.");
    await db.update(users).set({ email: body.email }).where(eq(users.id, me.id));
    await audit(ctx, me, "email.change", "user", me.id, { from: row.email.endsWith(".invalid") ? null : row.email, to: body.email });
    return { ok: true, email: body.email };
  });

  app.post("/api/auth/password", async (req) => {
    const me = currentUser(req);
    if (me.isApiKey) throw new HttpError(400, "The API key has no password.");
    const body = passwordBody.parse(req.body);
    const problem = passwordProblem(body.next);
    if (problem) throw new HttpError(400, problem);
    const [row] = await db.select().from(users).where(eq(users.id, me.id)).limit(1);
    if (!row || !(await verifyPassword(body.current, row.passwordHash))) throw new HttpError(400, "Your current password is not right.");
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(body.next), mustChangePassword: false })
      .where(eq(users.id, me.id));
    // Sign out other browsers; keep this one.
    await deleteUserSessions(db, me.id, req.sessionToken ?? undefined);
    await audit(ctx, me, "password.change", "user", me.id);
    return { ok: true };
  });
}
