import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UpdateError } from "../../updates/service.js";
import { APP_VERSION } from "../../version.js";
import { audit, currentUser, EVERYONE, HttpError, OWNER, requireRole, type AppContext } from "../context.js";

const settingsBody = z.object({ autoInstall: z.boolean(), installHour: z.number().int().min(0).max(23), backupKeep: z.number().int().min(1).max(365) }).partial().strict();
const installBody = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }).strict();

/** New versions of OpenTipsoi and database backups. Owners only, except the version number. */
export function registerUpdates(app: FastifyInstance, ctx: AppContext) {
  const updater = ctx.updater;
  const need = () => {
    if (!updater) throw new HttpError(404, "Updates are not available on this server.");
    return updater;
  };
  const wrap = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof UpdateError) throw new HttpError(409, err.message);
      throw err;
    }
  };

  /** For everyone signed in: which version is running, and whether owners have something to install. */
  app.get("/api/version", { preHandler: requireRole(EVERYONE) }, async (req) => {
    const status = updater && currentUser(req).role === "owner" ? await updater.status() : null;
    return { version: APP_VERSION, updateAvailable: status?.available[0]?.version ?? null };
  });

  app.get("/api/updates", { preHandler: requireRole(OWNER) }, async () => need().status());

  app.post("/api/updates/check", { preHandler: requireRole(OWNER) }, async () => need().check());

  app.post("/api/updates/install", { preHandler: requireRole(OWNER) }, async (req) => {
    const { version } = installBody.parse(req.body);
    const job = await wrap(() => need().start(version, currentUser(req)));
    return { job };
  });

  app.patch("/api/updates/settings", { preHandler: requireRole(OWNER) }, async (req) => {
    const body = settingsBody.parse(req.body);
    await need().saveSettings(body);
    await audit(ctx, currentUser(req), "update.settings", "system", null, body);
    return need().status();
  });

  app.post("/api/backups", { preHandler: requireRole(OWNER) }, async (req) => {
    const backup = await wrap(() => need().backupNow());
    await audit(ctx, currentUser(req), "backup.create", "system", backup.name);
    return { backup };
  });

  app.delete("/api/backups/:name", { preHandler: requireRole(OWNER) }, async (req) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    if (!(await need().deleteBackup(name))) throw new HttpError(404, "Backup not found.");
    await audit(ctx, currentUser(req), "backup.delete", "system", name);
    return need().status();
  });

  app.get("/api/backups/:name", { preHandler: requireRole(OWNER) }, async (req, reply) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    const file = need().backupPath(name);
    const st = file ? await stat(file).catch(() => null) : null;
    if (!file || !st?.isFile()) throw new HttpError(404, "Backup not found.");
    await audit(ctx, currentUser(req), "backup.download", "system", name);
    return reply
      .header("content-type", "application/octet-stream")
      .header("content-length", st.size)
      .header("content-disposition", `attachment; filename="${name}"`)
      .send(createReadStream(file));
  });
}
