import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { notificationLog, notificationSettings } from "../../db/schema.js";
import { decryptSetting, encryptSetting } from "../../notify/secret.js";
import { deliver, getNotificationSettings, smsNumber } from "../../notify/service.js";
import { audit, currentUser, HttpError, MANAGERS, requireRole, type AppContext } from "../context.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 10:00.");

const patchBody = z
  .object({
    emailEnabled: z.boolean(),
    smtpHost: z.string().trim().max(200).nullable(),
    smtpPort: z.number().int().min(1).max(65535),
    smtpSecure: z.boolean(),
    smtpUser: z.string().trim().max(200).nullable(),
    /** Plain text in; stored encrypted. Empty string clears it; leave out to keep it. */
    smtpPassword: z.string().max(500),
    fromAddress: z.string().trim().max(200).nullable(),
    smsEnabled: z.boolean(),
    smsUrl: z
      .string()
      .trim()
      .max(2000)
      .refine((v) => v === "" || (/^https?:\/\//.test(v) && v.includes("{to}") && v.includes("{message}")), "The SMS link must start with http(s):// and contain {to} and {message}."),
    smsMethod: z.enum(["GET", "POST"]),
    leaveAlerts: z.boolean(),
    payslipAlerts: z.boolean(),
    digestTime: time.nullable(),
    absentAlertMinutes: z.number().int().min(5).max(600).nullable(),
    deviceOfflineMinutes: z.number().int().min(5).max(1440).nullable(),
  })
  .partial()
  .strict();

/** Email and SMS settings, a test message, and the log of what was sent. */
export function registerNotifications(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;
  const managers = { preHandler: requireRole(MANAGERS) };

  const publicSettings = async () => {
    const { smtpPasswordEnc, smsUrlEnc, ...rest } = await getNotificationSettings(db);
    const smsUrl = decryptSetting(smsUrlEnc, ctx.adminToken);
    return {
      ...rest,
      hasSmtpPassword: !!smtpPasswordEnc,
      smtpPasswordReadable: !smtpPasswordEnc || decryptSetting(smtpPasswordEnc, ctx.adminToken) !== null,
      hasSmsUrl: !!smsUrlEnc,
      smsUrlReadable: !smsUrlEnc || smsUrl !== null,
      // Show where it goes, never the key in it.
      smsHost: smsUrl ? new URL(smsUrl).host : null,
    };
  };

  app.get("/api/notifications/settings", managers, publicSettings);

  app.patch("/api/notifications/settings", managers, async (req) => {
    const { smtpPassword, smsUrl, ...body } = patchBody.parse(req.body);
    await getNotificationSettings(db);
    const set: Partial<typeof notificationSettings.$inferInsert> = { ...body, updatedAt: new Date() };
    if (smtpPassword !== undefined) set.smtpPasswordEnc = smtpPassword ? encryptSetting(smtpPassword, ctx.adminToken) : null;
    if (smsUrl !== undefined) set.smsUrlEnc = smsUrl ? encryptSetting(smsUrl, ctx.adminToken) : null;
    if (body.fromAddress && !z.string().email().safeParse(body.fromAddress.replace(/^.*<(.+)>$/, "$1")).success) {
      throw new HttpError(400, "The sender must be an email address, like attendance@example.com or Company <hr@example.com>.");
    }
    await db.update(notificationSettings).set(set).where(eq(notificationSettings.id, 1));
    // Never write secrets to the activity log.
    await audit(ctx, currentUser(req), "notifications.settings", "notification_settings", 1, {
      ...body,
      ...(smtpPassword !== undefined ? { smtpPassword: smtpPassword ? "changed" : "removed" } : {}),
      ...(smsUrl !== undefined ? { smsUrl: smsUrl ? "changed" : "removed" } : {}),
    });
    return publicSettings();
  });

  /** Send one test message now and say whether it worked. */
  app.post("/api/notifications/test", managers, async (req) => {
    const body = z.object({ channel: z.enum(["email", "sms"]), to: z.string().trim().min(3).max(200) }).strict().parse(req.body);
    const settings = await getNotificationSettings(db);
    if (body.channel === "email" && !(settings.emailEnabled && settings.smtpHost && settings.fromAddress)) throw new HttpError(400, "Turn on email and fill in the server and sender first.");
    if (body.channel === "sms" && !(settings.smsEnabled && settings.smsUrlEnc)) throw new HttpError(400, "Turn on SMS and enter the gateway link first.");
    const to = body.channel === "sms" ? smsNumber(body.to) : body.to;
    if (!to) throw new HttpError(400, "Enter a mobile number like 01711000000.");
    const key = `test:${Date.now()}`;
    await deliver(ctx, [{ key, channel: body.channel, to, subject: "OpenTipsoi test message", text: "This is a test message from OpenTipsoi. Alerts are working." }], settings);
    const [row] = await db.select().from(notificationLog).where(eq(notificationLog.key, key));
    if (!row) throw new HttpError(500, "The message was not sent.");
    if (row.status === "failed") throw new HttpError(502, `Sending failed: ${row.error}`);
    await audit(ctx, currentUser(req), "notifications.test", "notification_settings", 1, { channel: body.channel });
    return { ok: true };
  });

  app.get("/api/notifications/log", managers, async () => db.select().from(notificationLog).orderBy(desc(notificationLog.at)).limit(200));
}
