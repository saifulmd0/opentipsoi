import { and, desc, eq, lt, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditLog } from "../../db/schema.js";
import { EVERYONE, MANAGERS, requireRole, type AppContext } from "../context.js";

const punchQuery = z.object({
  device: z.string().optional(),
  user: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(200),
});

const auditQuery = z.object({
  entity: z.string().max(40).optional(),
  entityId: z.string().max(80).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Punch history, the live event stream, and the activity log. */
export function registerActivity(app: FastifyInstance, ctx: AppContext) {
  const { store, live, db } = ctx;

  app.get("/api/punches", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const q = punchQuery.parse(req.query);
    let deviceId: number | undefined;
    if (q.device) {
      const device = await store.findDevice(q.device);
      if (!device) return [];
      deviceId = device.id;
    }
    return store.listPunches({ deviceId, deviceUserId: q.user, from: q.from, to: q.to, limit: q.limit });
  });

  /** Server-Sent Events: punches and device changes as they happen. */
  app.get("/api/events", { preHandler: requireRole(EVERYONE) }, (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");
    const send = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    live.on("event", send);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      live.off("event", send);
    });
  });

  /** Who changed what, newest first. Page with ?before=<id>. */
  app.get("/api/activity", { preHandler: requireRole(MANAGERS) }, async (req) => {
    const q = auditQuery.parse(req.query);
    const where: SQL[] = [];
    if (q.entity) where.push(eq(auditLog.entity, q.entity));
    if (q.entityId) where.push(eq(auditLog.entityId, q.entityId));
    if (q.before) where.push(lt(auditLog.id, q.before));
    return db.select().from(auditLog).where(and(...where)).orderBy(desc(auditLog.id)).limit(q.limit);
  });
}
