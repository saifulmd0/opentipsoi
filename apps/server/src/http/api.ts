import { existsSync } from "node:fs";
import path from "node:path";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";
import { z } from "zod";
import { CommandError } from "../devices/session.js";
import { HttpError, type AppContext } from "./context.js";
import { registerActivity } from "./routes/activity.js";
import { registerAuth } from "./routes/auth.js";
import { registerDevices } from "./routes/devices.js";
import { registerEmployees } from "./routes/employees.js";
import { registerAttendance } from "./routes/attendance.js";
import { registerLeave } from "./routes/leave.js";
import { registerFiles } from "./routes/files.js";
import { registerIntegrations } from "./routes/integrations.js";
import { registerPush } from "./routes/push.js";
import { registerIntegrationApi } from "../integrations/api.js";
import { Integrations } from "../integrations/service.js";
import { registerPayroll } from "./routes/payroll.js";
import { registerPortal } from "./routes/portal.js";
import { registerNotifications } from "./routes/notifications.js";
import { registerOrg } from "./routes/org.js";
import { registerOverview } from "./routes/overview.js";
import { registerSchedules } from "./routes/schedules.js";
import { registerTeam } from "./routes/team.js";
import { registerUpdates } from "./routes/updates.js";

export type { AppContext } from "./context.js";

/** Friendly messages for unique constraints (Postgres error 23505). */
const DUPLICATE_MESSAGES: Record<string, string> = {
  employees_code_unique: "That employee number is already used.",
  employees_device_user_id_unique: "That device ID already belongs to another employee.",
  users_email_unique: "An account with that email already exists.",
  branches_name_unique: "A branch with that name already exists.",
  departments_name_unique: "A department with that name already exists.",
  designations_name_unique: "A designation with that name already exists.",
  shifts_name_unique: "A shift with that name already exists.",
  holidays_date_branch: "There is already a holiday on that date.",
  leave_types_name_unique: "A leave type with that name already exists.",
  users_employee_id_unique: "This employee already has a portal account.",
  payroll_runs_month_unique: "Payroll for that month has already been started.",
  salary_components_name_unique: "A salary part with that name already exists.",
  salary_components_code_unique: "A salary part with that code already exists.",
};

function postgresError(err: unknown): { code?: string; constraint_name?: string; constraint?: string } | null {
  const e = (err as { cause?: unknown })?.cause ?? err;
  return e && typeof e === "object" && "code" in e ? (e as { code?: string; constraint_name?: string }) : null;
}

/** The HTTP API and the web interface. */
export function buildApi(ctx: AppContext): FastifyInstance {
  const logger: FastifyBaseLogger = ctx.logger.child({ component: "api" });
  ctx.integrations ??= new Integrations({ db: ctx.db, logger: ctx.logger, secret: ctx.adminToken });
  // Live-event streams stay open forever; close them instead of waiting on shutdown.
  const app = Fastify({ loggerInstance: logger, forceCloseConnections: true, trustProxy: ctx.trustProxy ?? false });
  app.register(fastifyCookie);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.code(400).send({ error: err.issues.map((i) => i.message).join(" "), code: "invalid", issues: err.issues });
    }
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    if (err instanceof CommandError) {
      const status = err.code === "disconnected" ? 409 : err.code === "timeout" ? 504 : 502;
      return reply.code(status).send({ error: err.message, code: err.code, device: err.reply });
    }
    if (err instanceof RangeError) return reply.code(400).send({ error: err.message });
    const pg = postgresError(err);
    if (pg?.code === "23505") {
      const name = pg.constraint_name ?? pg.constraint ?? "";
      return reply.code(409).send({ error: DUPLICATE_MESSAGES[name] ?? "That already exists.", code: "duplicate" });
    }
    if (pg?.code === "23503") {
      const name = pg.constraint_name ?? pg.constraint ?? "";
      if (name.includes("shift_id")) return reply.code(409).send({ error: "That shift is still in use. Move its people to another shift first.", code: "in_use" });
      return reply.code(400).send({ error: "That refers to something that no longer exists.", code: "reference" });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    app.log.error({ err }, "request failed");
    return reply.code(500).send({ error: "Something went wrong on the server." });
  });

  app.get("/health", async () => ({ ok: true }));

  app.register(async (api) => {
    registerAuth(api, ctx);
    registerTeam(api, ctx);
    registerOrg(api, ctx);
    registerEmployees(api, ctx);
    registerDevices(api, ctx);
    registerActivity(api, ctx);
    registerSchedules(api, ctx);
    registerAttendance(api, ctx);
    registerLeave(api, ctx);
    registerFiles(api, ctx);
    registerPayroll(api, ctx);
    registerPortal(api, ctx);
    registerNotifications(api, ctx);
    registerUpdates(api, ctx);
    registerOverview(api, ctx);
    registerIntegrations(api, ctx);
    registerPush(api, ctx);
  });
  // For other software: its own API-key sign-in, separate from staff sessions.
  app.register(async (v1) => registerIntegrationApi(v1, ctx));

  const webRoot = ctx.webRoot;
  if (webRoot && existsSync(path.join(webRoot, "index.html"))) {
    app.register(fastifyStatic, { root: webRoot });
    // Client-side routes such as /devices/P20500042 load the app shell.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  }

  return app;
}
