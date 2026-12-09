import type { FastifyReply, FastifyRequest } from "fastify";
import type { Logger } from "pino";
import type { AuthUser } from "../auth/sessions.js";
import type { Database } from "../db/index.js";
import { auditLog, type Role } from "../db/schema.js";
import type { DeviceGateway } from "../devices/gateway.js";
import type { DeviceStore } from "../devices/store.js";
import type { Integrations } from "../integrations/service.js";
import type { LiveEvents } from "../live.js";
import type { Updater } from "../updates/service.js";
import type { PushAlerts } from "../notify/push.js";

export interface AppContext {
  db: Database;
  gateway: DeviceGateway;
  store: DeviceStore;
  live: LiveEvents;
  logger: Logger;
  /** ADMIN_API_TOKEN: the one-time setup key, and a service key for scripts. */
  adminToken: string;
  /** Folder with the built web interface (apps/web/dist). Served at / when present. */
  webRoot?: string;
  /** Diagnostics: POST /api/devices/:serial/raw (owner only). */
  enableRawCommands?: boolean;
  /** Trust X-Forwarded-* headers (behind a reverse proxy or hosting service). */
  trustProxy?: boolean | string[];
  /** New versions and backups. Absent in tests. */
  updater?: Updater;
  /** API keys, webhooks and the event feed. Made by buildApi when not given. */
  integrations?: Integrations;
  /** Punch alerts by Web Push. Absent: no alerts. */
  push?: PushAlerts;
}

declare module "fastify" {
  interface FastifyRequest {
    /** The signed-in person (or the API key), set for every /api request. */
    user: AuthUser | null;
    sessionToken: string | null;
  }
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found.`);

export const EVERYONE: Role[] = ["owner", "admin", "hr"];
export const MANAGERS: Role[] = ["owner", "admin"];
export const OWNER: Role[] = ["owner"];

/** preHandler: only these roles may use the route. */
export function requireRole(roles: Role[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw new HttpError(401, "Sign in first.", "signed_out");
    if (!roles.includes(req.user.role)) throw new HttpError(403, "Your role does not allow this.", "forbidden");
  };
}

export function currentUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, "Sign in first.", "signed_out");
  return req.user;
}

/** Record a change in the activity log. Never throws: a failed log entry must not undo the change. */
export async function audit(
  ctx: Pick<AppContext, "db" | "logger">,
  user: AuthUser | null,
  action: string,
  entity: string,
  entityId: string | number | null,
  details?: Record<string, unknown>,
): Promise<void> {
  try {
    await ctx.db.insert(auditLog).values({
      userId: user && !user.isApiKey ? user.id : null,
      actor: user ? (user.isApiKey ? user.name : `${user.name} <${user.email}>`) : "system",
      action,
      entity,
      entityId: entityId === null ? null : String(entityId),
      details: details ?? null,
    });
  } catch (err) {
    ctx.logger.error({ err, action, entity, entityId }, "could not write activity log");
  }
}
