import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { apiKeys, API_SCOPES, integrationEvents, webhookDeliveries, webhooks } from "../../db/schema.js";
import { EVENT_CATALOG, EVENT_TYPES, isEventType, SCOPE_INFO } from "../../integrations/events.js";
import { mcpTools, RATE_LIMIT } from "../../integrations/api.js";
import { newApiKey, newWebhookSecret, webhookUrlProblem } from "../../integrations/service.js";
import { audit, currentUser, HttpError, MANAGERS, notFound, requireRole, type AppContext } from "../context.js";

const idParams = z.object({ id: z.coerce.number().int().positive() });
const keyBody = z
  .object({
    name: z.string().trim().min(1, "Give the key a name, e.g. the program that will use it.").max(100),
    scopes: z.array(z.enum(API_SCOPES)).min(1, "Choose at least one permission."),
  })
  .strict();
const events = z
  .array(z.string())
  .min(1, "Choose at least one event.")
  .refine((list) => list.every((e) => e === "*" || isEventType(e)), "Unknown event type.");
const hookBody = z
  .object({
    name: z.string().trim().min(1, "Give the webhook a name.").max(100),
    url: z.string().trim().max(2000),
    events,
    active: z.boolean().optional(),
  })
  .strict();

/** Settings → Integrations: API keys and webhooks. Owners and admins only. */
export function registerIntegrations(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const guard = { preHandler: requireRole(MANAGERS) };
  const integrations = ctx.integrations!;

  /** What can be chosen: permissions, events, and the MCP tools a key with every permission gets. */
  app.get("/api/integrations/meta", guard, async () => ({
    scopes: API_SCOPES.map((s) => ({ id: s, description: SCOPE_INFO[s] })),
    events: EVENT_TYPES.map((t) => ({ id: t, scope: EVENT_CATALOG[t].scope, description: EVENT_CATALOG[t].description })),
    tools: mcpTools(new Set(API_SCOPES)).map((t) => ({ name: t.name, title: t.title, readOnly: t.annotations.readOnlyHint })),
    rateLimit: RATE_LIMIT,
  }));

  /* ---------------- API keys ---------------- */
  const keyColumns = {
    id: apiKeys.id,
    name: apiKeys.name,
    prefix: apiKeys.prefix,
    scopes: apiKeys.scopes,
    createdByName: apiKeys.createdByName,
    createdAt: apiKeys.createdAt,
    lastUsedAt: apiKeys.lastUsedAt,
    lastUsedIp: apiKeys.lastUsedIp,
    revokedAt: apiKeys.revokedAt,
  };

  app.get("/api/integrations/keys", guard, async () => db.select(keyColumns).from(apiKeys).orderBy(desc(apiKeys.id)));

  /** The key itself is in this answer only; afterwards just its first characters are known. */
  app.post("/api/integrations/keys", guard, async (req) => {
    const me = currentUser(req);
    const body = keyBody.parse(req.body);
    const { token, prefix, hash } = newApiKey();
    const scopes = API_SCOPES.filter((s) => body.scopes.includes(s));
    const [row] = await db
      .insert(apiKeys)
      .values({ name: body.name, prefix, tokenHash: hash, scopes, createdBy: me.isApiKey ? null : me.id, createdByName: me.name })
      .returning(keyColumns);
    integrations.invalidate();
    await audit(ctx, me, "api_key.create", "api_key", row!.id, { name: body.name, scopes });
    return { ...row!, key: token };
  });

  /** Revoked keys stop working at once, and the webhooks they added stop too. Kept in the list for the record. */
  app.delete("/api/integrations/keys/:id", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt))).returning();
    if (!row) throw notFound("API key");
    await db.update(webhooks).set({ active: false, disabledReason: "The API key that added it was revoked.", updatedAt: new Date() }).where(eq(webhooks.apiKeyId, id));
    integrations.invalidate();
    await audit(ctx, currentUser(req), "api_key.revoke", "api_key", id, { name: row.name });
    return { ok: true };
  });

  /* ---------------- Webhooks ---------------- */
  const hookColumns = {
    id: webhooks.id,
    name: webhooks.name,
    url: webhooks.url,
    events: webhooks.events,
    active: webhooks.active,
    disabledReason: webhooks.disabledReason,
    apiKeyId: webhooks.apiKeyId,
    createdByName: webhooks.createdByName,
    createdAt: webhooks.createdAt,
    lastSuccessAt: webhooks.lastSuccessAt,
    lastFailureAt: webhooks.lastFailureAt,
  };

  app.get("/api/integrations/webhooks", guard, async () => {
    const rows = await db.select(hookColumns).from(webhooks).orderBy(desc(webhooks.id));
    const counts = await db
      .select({
        webhookId: webhookDeliveries.webhookId,
        pending: sql<number>`count(*) filter (where ${webhookDeliveries.status} = 'pending')::int`,
        failed: sql<number>`count(*) filter (where ${webhookDeliveries.status} = 'failed' and ${webhookDeliveries.createdAt} > now() - interval '7 days')::int`,
      })
      .from(webhookDeliveries)
      .groupBy(webhookDeliveries.webhookId);
    const by = new Map(counts.map((c) => [c.webhookId, c]));
    return rows.map((r) => ({ ...r, pending: by.get(r.id)?.pending ?? 0, failedThisWeek: by.get(r.id)?.failed ?? 0 }));
  });

  const checkUrl = (url: string) => {
    const problem = webhookUrlProblem(url, integrations.allowLoopback);
    if (problem) throw new HttpError(400, problem, "invalid_url");
  };

  /** The signing secret is in this answer; it can be shown again later with /secret. */
  app.post("/api/integrations/webhooks", guard, async (req) => {
    const me = currentUser(req);
    const body = hookBody.parse(req.body);
    checkUrl(body.url);
    const secret = newWebhookSecret();
    const [row] = await db
      .insert(webhooks)
      .values({ name: body.name, url: body.url, events: body.events.includes("*") ? ["*"] : body.events, active: body.active ?? true, secretEnc: integrations.encryptSecret(secret), createdByName: me.name })
      .returning(hookColumns);
    integrations.invalidate();
    await audit(ctx, me, "webhook.create", "webhook", row!.id, { name: body.name, url: body.url, events: row!.events });
    return { ...row!, secret };
  });

  app.patch("/api/integrations/webhooks/:id", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = hookBody.partial().strict().parse(req.body);
    if (body.url !== undefined) checkUrl(body.url);
    const set: Partial<typeof webhooks.$inferInsert> = { ...body, updatedAt: new Date() };
    if (body.events) set.events = body.events.includes("*") ? ["*"] : body.events;
    if (body.active) set.disabledReason = null;
    const [row] = await db.update(webhooks).set(set).where(eq(webhooks.id, id)).returning(hookColumns);
    if (!row) throw notFound("Webhook");
    integrations.invalidate();
    await audit(ctx, currentUser(req), "webhook.update", "webhook", id, body);
    return row;
  });

  app.delete("/api/integrations/webhooks/:id", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db.delete(webhooks).where(eq(webhooks.id, id)).returning({ name: webhooks.name, url: webhooks.url });
    if (!row) throw notFound("Webhook");
    integrations.invalidate();
    await audit(ctx, currentUser(req), "webhook.delete", "webhook", id, row);
    return { ok: true };
  });

  app.get("/api/integrations/webhooks/:id/secret", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const [row] = await db.select({ secretEnc: webhooks.secretEnc }).from(webhooks).where(eq(webhooks.id, id));
    if (!row) throw notFound("Webhook");
    const secret = integrations.readSecret(row.secretEnc);
    if (!secret) throw new HttpError(409, "The secret cannot be read because the server key changed. Make a new one.", "unreadable");
    await audit(ctx, currentUser(req), "webhook.secret_view", "webhook", id);
    return { secret };
  });

  /** A new secret replaces the old one at once: update the receiving end straight after. */
  app.post("/api/integrations/webhooks/:id/secret", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const secret = newWebhookSecret();
    const [row] = await db.update(webhooks).set({ secretEnc: integrations.encryptSecret(secret), updatedAt: new Date() }).where(eq(webhooks.id, id)).returning({ id: webhooks.id });
    if (!row) throw notFound("Webhook");
    await audit(ctx, currentUser(req), "webhook.secret_rotate", "webhook", id);
    return { secret };
  });

  app.post("/api/integrations/webhooks/:id/test", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const result = await integrations.sendTest(id);
    if (!result) throw notFound("Webhook");
    return deliveryOut(result, "webhook.test");
  });

  app.get("/api/integrations/webhooks/:id/deliveries", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const q = z.object({ status: z.enum(["pending", "delivered", "failed", "all"]).default("all"), before: z.coerce.number().int().positive().optional() }).parse(req.query);
    const where = [eq(webhookDeliveries.webhookId, id)];
    if (q.status !== "all") where.push(eq(webhookDeliveries.status, q.status));
    if (q.before) where.push(lt(webhookDeliveries.id, q.before));
    const rows = await db
      .select({ d: webhookDeliveries, type: integrationEvents.type, data: integrationEvents.data, occurredAt: integrationEvents.occurredAt })
      .from(webhookDeliveries)
      .innerJoin(integrationEvents, eq(integrationEvents.id, webhookDeliveries.eventId))
      .where(and(...where))
      .orderBy(desc(webhookDeliveries.id))
      .limit(50);
    return rows.map((r) => ({ ...deliveryOut(r.d, r.type), eventId: `evt_${r.d.eventId}`, occurredAt: r.occurredAt, data: r.data }));
  });

  app.post("/api/integrations/deliveries/:id/resend", guard, async (req) => {
    const { id } = idParams.parse(req.params);
    const row = await integrations.resend(id);
    if (!row) throw notFound("Delivery");
    return deliveryOut(row, null);
  });
}

function deliveryOut(d: typeof webhookDeliveries.$inferSelect, type: string | null) {
  return {
    id: d.id,
    type,
    status: d.status,
    attempts: d.attempts,
    nextAttemptAt: d.status === "pending" ? d.nextAttemptAt : null,
    lastAttemptAt: d.lastAttemptAt,
    responseStatus: d.responseStatus,
    responseBody: d.responseBody,
    error: d.error,
    durationMs: d.durationMs,
    createdAt: d.createdAt,
  };
}
