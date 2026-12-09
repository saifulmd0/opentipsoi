import { asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { branches, companySettings, departments, designations, PORTAL_PUNCH_MODES, TIME_FORMATS } from "../../db/schema.js";
import { audit, currentUser, HttpError, EVERYONE, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const TABLES = { branches, departments, designations } as const;
type Kind = keyof typeof TABLES;
const kindParams = z.object({ kind: z.enum(["branches", "departments", "designations"]) });
const itemParams = kindParams.extend({ id: z.coerce.number().int().positive() });
const itemBody = z.object({
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().max(300).nullable().optional(),
});
const companyBody = z.object({ name: z.string().trim().min(1).max(200), requireStaffTwoFactor: z.boolean(), timeFormat: z.enum(TIME_FORMATS), portalPunch: z.enum(PORTAL_PUNCH_MODES), deductTimeAway: z.boolean() }).partial().strict();

const SINGULAR: Record<Kind, string> = { branches: "Branch", departments: "Department", designations: "Designation" };

/** Company name, branches, departments and designations. */
export function registerOrg(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get("/api/org", { preHandler: requireRole(EVERYONE) }, async () => {
    const [company] = await db.select().from(companySettings).limit(1);
    return {
      company: { name: company?.name ?? "My company", timeZone: company?.timeZone ?? "Asia/Dhaka", requireStaffTwoFactor: company?.requireStaffTwoFactor ?? false, timeFormat: company?.timeFormat ?? "12h", portalPunch: company?.portalPunch ?? "approval", deductTimeAway: company?.deductTimeAway ?? true },
      branches: await db.select().from(branches).orderBy(asc(branches.name)),
      departments: await db.select().from(departments).orderBy(asc(departments.name)),
      designations: await db.select().from(designations).orderBy(asc(designations.name)),
    };
  });

  app.patch("/api/org/company", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const body = companyBody.parse(req.body);
    if (body.requireStaffTwoFactor && !currentUser(req).twoFactor && !currentUser(req).isApiKey) {
      throw new HttpError(400, "Turn on two-step sign-in for your own account first (My account), so you are not locked out.");
    }
    await db.update(companySettings).set({ ...body, updatedAt: new Date() });
    await audit(ctx, currentUser(req), "company.update", "company", 1, body);
    return { ok: true };
  });

  app.post("/api/org/:kind", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { kind } = kindParams.parse(req.params);
    const body = itemBody.parse(req.body);
    const values = kind === "branches" ? body : { name: body.name };
    const [row] = await db.insert(TABLES[kind]).values(values).returning();
    await audit(ctx, currentUser(req), `${kind}.create`, kind, row!.id, values);
    return row;
  });

  app.patch("/api/org/:kind/:id", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { kind, id } = itemParams.parse(req.params);
    const body = itemBody.parse(req.body);
    const table = TABLES[kind];
    const values = kind === "branches" ? body : { name: body.name };
    const [row] = await db.update(table).set(values).where(eq(table.id, id)).returning();
    if (!row) throw notFound(SINGULAR[kind]);
    await audit(ctx, currentUser(req), `${kind}.update`, kind, id, values);
    return row;
  });

  /** Employees and devices linked to it keep working; their link is simply cleared. */
  app.delete("/api/org/:kind/:id", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const { kind, id } = itemParams.parse(req.params);
    const table = TABLES[kind];
    const [row] = await db.delete(table).where(eq(table.id, id)).returning();
    if (!row) throw notFound(SINGULAR[kind]);
    await audit(ctx, currentUser(req), `${kind}.delete`, kind, id, { name: row.name });
    return { ok: true };
  });
}
