import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { pushSubscriptions } from "../../db/schema.js";
import { audit, currentUser, EVERYONE, HttpError, requireRole, type AppContext } from "../context.js";

const subscriptionBody = z.object({
  endpoint: z.string().url().startsWith("https://").max(1000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  lang: z.enum(["en", "bn"]).default("en"),
});
const endpointBody = z.object({ endpoint: z.string().max(1000) });

/** Punch alerts: owners, admins and HR turn them on for each phone or computer. */
export function registerPush(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const staff = { preHandler: requireRole(EVERYONE) };
  const push = () => {
    if (!ctx.push) throw new HttpError(503, "Alerts are not available on this server.");
    return ctx.push;
  };
  const person = (req: Parameters<typeof currentUser>[0]) => {
    const user = currentUser(req);
    if (user.isApiKey) throw new HttpError(403, "Alerts are for people's own accounts, not API keys.", "forbidden");
    return user;
  };

  app.get("/api/push/key", staff, async () => ({ publicKey: (await push().keys()).publicKey }));

  /** This device wants alerts for the signed-in person. */
  app.post("/api/push/subscriptions", staff, async (req) => {
    const user = person(req);
    const body = subscriptionBody.parse(req.body);
    const values = { userId: user.id, endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, lang: body.lang, userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null };
    const [before] = await db.select({ userId: pushSubscriptions.userId }).from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, body.endpoint));
    await db.insert(pushSubscriptions).values(values).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values });
    // Refreshing the same device (its language, say) is not worth a line in the activity log.
    if (before?.userId !== user.id) await audit(ctx, user, "push.subscribe", "user", user.id, { service: new URL(body.endpoint).host });
    return { ok: true };
  });

  app.delete("/api/push/subscriptions", staff, async (req) => {
    const user = person(req);
    const { endpoint } = endpointBody.parse(req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, user.id)));
    return { ok: true };
  });

  /** Is this device signed up for me? (A device can be signed up for someone else who used it before.) */
  app.post("/api/push/subscriptions/check", staff, async (req) => {
    const user = person(req);
    const { endpoint } = endpointBody.parse(req.body);
    const [row] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, user.id)));
    return { subscribed: !!row };
  });

  app.post("/api/push/test", staff, async (req) => push().test(person(req).id));
}
