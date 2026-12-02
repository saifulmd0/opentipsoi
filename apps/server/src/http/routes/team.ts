import { and, asc, count, eq, ne, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { hashPassword, temporaryPassword } from "../../auth/password.js";
import { deleteUserSessions } from "../../auth/sessions.js";
import { ROLES, users } from "../../db/schema.js";
import { audit, currentUser, HttpError, MANAGERS, notFound, OWNER, requireRole, type AppContext } from "../context.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const createBody = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
  role: z.enum(ROLES),
});
const patchBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
    role: z.enum(ROLES),
    active: z.boolean(),
  })
  .partial()
  .strict();

const columns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  active: users.active,
  mustChangePassword: users.mustChangePassword,
  twoFactor: sql<boolean>`${users.totpSecret} is not null`,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
};

/** Accounts of the people who use OpenTipsoi: owners, admins, HR. */
export function registerTeam(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const guard = { preHandler: requireRole(MANAGERS) };

  const activeOwners = async (exceptId?: number) => {
    const [{ n }] = (await db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, "owner"), eq(users.active, true), exceptId ? ne(users.id, exceptId) : undefined))) as [{ n: number }];
    return n;
  };

  // Employee portal accounts are managed from each employee's page, not here.
  app.get("/api/team", guard, async () => db.select(columns).from(users).where(ne(users.role, "employee")).orderBy(asc(users.name)));

  /** Create an account with a temporary password, shown once, which must be changed at first sign-in. */
  app.post("/api/team", guard, async (req) => {
    const me = currentUser(req);
    const body = createBody.parse(req.body);
    if (body.role === "owner" && me.role !== "owner") throw new HttpError(403, "Only an owner can add another owner.");
    const password = temporaryPassword();
    const [created] = await db
      .insert(users)
      .values({ ...body, passwordHash: await hashPassword(password), mustChangePassword: true })
      .returning(columns);
    await audit(ctx, me, "team.create", "user", created!.id, { email: body.email, role: body.role });
    return { user: created, temporaryPassword: password };
  });

  app.patch("/api/team/:id", guard, async (req) => {
    const me = currentUser(req);
    const { id } = idParams.parse(req.params);
    const body = patchBody.parse(req.body);
    const [target] = await db.select(columns).from(users).where(and(eq(users.id, id), ne(users.role, "employee"))).limit(1);
    if (!target) throw notFound("Account");
    if (me.role !== "owner" && (target.role === "owner" || body.role === "owner")) {
      throw new HttpError(403, "Only an owner can change an owner's account.");
    }
    if (id === me.id && (body.active === false || (body.role && body.role !== me.role))) {
      throw new HttpError(400, "You cannot deactivate yourself or change your own role.");
    }
    const losesOwner = target.role === "owner" && target.active && (body.active === false || (body.role && body.role !== "owner"));
    if (losesOwner && (await activeOwners(id)) === 0) throw new HttpError(400, "Keep at least one active owner.");

    const [updated] = await db.update(users).set(body).where(eq(users.id, id)).returning(columns);
    if (body.active === false || body.role) await deleteUserSessions(db, id);
    await audit(ctx, me, "team.update", "user", id, body);
    return updated;
  });

  app.post("/api/team/:id/reset-password", guard, async (req) => {
    const me = currentUser(req);
    const { id } = idParams.parse(req.params);
    const [target] = await db.select(columns).from(users).where(and(eq(users.id, id), ne(users.role, "employee"))).limit(1);
    if (!target) throw notFound("Account");
    if (target.role === "owner" && me.role !== "owner") throw new HttpError(403, "Only an owner can reset an owner's password.");
    const password = temporaryPassword();
    await db.update(users).set({ passwordHash: await hashPassword(password), mustChangePassword: true }).where(eq(users.id, id));
    await deleteUserSessions(db, id);
    await audit(ctx, me, "team.reset_password", "user", id);
    return { temporaryPassword: password };
  });

  /** For someone who lost their phone: turn off their two-step sign-in so they can sign in with the password. */
  app.post("/api/team/:id/reset-2fa", { preHandler: requireRole(OWNER) }, async (req) => {
    const me = currentUser(req);
    const { id } = idParams.parse(req.params);
    const [target] = await db.update(users).set({ totpSecret: null, totpLastStep: null }).where(and(eq(users.id, id), ne(users.role, "employee"))).returning({ id: users.id });
    if (!target) throw notFound("Account");
    await deleteUserSessions(db, id);
    await audit(ctx, me, "2fa.reset", "user", id);
    return { ok: true };
  });
}
