/**
 * Punch alerts by Web Push: each staff member who turns them on gets a
 * notification for every punch on their phone or computer, whether OpenTipsoi is
 * open there or not. The browser's own push service (Google's, Mozilla's,
 * Apple's) carries them, so the server needs internet access; the alert text is
 * encrypted on the way and only the device can read it.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Logger } from "pino";
import webpush from "web-push";
import { clockText } from "../attendance/time.js";
import type { Database } from "../db/index.js";
import { companySettings, pushKeys, pushSubscriptions, ROLES, users } from "../db/schema.js";
import type { DeviceGateway } from "../devices/gateway.js";

export interface PushMessage {
  title: string;
  body: string;
  /** Alerts with the same tag replace each other. */
  tag: string;
  /** Opened when the alert is tapped. */
  url: string;
}

type Send = typeof webpush.sendNotification;
type Lang = "en" | "bn";

/** Punches a device sends late (it was offline, then caught up) are not news. */
const FRESH_MS = 10 * 60_000;
// Push services want a way to reach whoever runs the server; the project page will do.
const SUBJECT = "https://github.com/saifulmd0/opentipsoi";

const TEXT: Record<Lang, { punched: string; portal: string; portalWaiting: string; test: string; testBody: string; user: string }> = {
  en: {
    punched: "Punched at {time}",
    portal: "Punched from the portal at {time}",
    portalWaiting: "Punched from the portal at {time}, waiting for approval",
    test: "Punch alerts are on",
    testBody: "You will get an alert like this for every punch.",
    user: "User {id}",
  },
  bn: {
    punched: "{time}-এ পাঞ্চ করেছেন",
    portal: "{time}-এ পোর্টাল থেকে পাঞ্চ করেছেন",
    portalWaiting: "{time}-এ পোর্টাল থেকে পাঞ্চ করেছেন, অনুমোদনের অপেক্ষায়",
    test: "পাঞ্চের সতর্কবার্তা চালু আছে",
    testBody: "প্রতিটি পাঞ্চে এভাবে সতর্কবার্তা পাবেন।",
    user: "ব্যবহারকারী {id}",
  },
};
const fill = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

export class PushAlerts {
  private keyPair: { publicKey: string; privateKey: string } | null = null;
  private readonly send: Send;

  constructor(private readonly opts: { db: Database; logger: Logger; send?: Send }) {
    this.send = opts.send ?? webpush.sendNotification.bind(webpush);
  }

  /** The server's public key, which browsers need to subscribe. Made once and kept. */
  async keys(): Promise<{ publicKey: string; privateKey: string }> {
    if (this.keyPair) return this.keyPair;
    let [row] = await this.opts.db.select().from(pushKeys).limit(1);
    if (!row) {
      const made = webpush.generateVAPIDKeys();
      await this.opts.db.insert(pushKeys).values({ id: 1, ...made }).onConflictDoNothing();
      [row] = await this.opts.db.select().from(pushKeys).limit(1);
    }
    this.keyPair = { publicKey: row!.publicKey, privateKey: row!.privateKey };
    return this.keyPair;
  }

  /** Alerts for punches as devices send them. */
  wireGateway(gateway: DeviceGateway) {
    gateway.on("punch", (p) => {
      if (!p.punchedAt || Date.now() - p.punchedAt.getTime() > FRESH_MS) return;
      const at = p.punchedAt;
      void this.toStaff((lang, clock) => ({
        title: (lang === "bn" && p.userNameBn) || p.userName || fill(TEXT[lang].user, { id: p.deviceUserId }),
        body: fill(TEXT[lang].punched, { time: clock(at) }),
        tag: `punch-${p.id}`,
        url: "/punches",
      })).catch((err) => this.opts.logger.warn({ err }, "punch alerts failed"));
    });
  }

  /** An employee punched from their portal. */
  portalPunch(p: { id: number; nameEn: string; nameBn: string | null; at: Date; pending: boolean }) {
    void this.toStaff((lang, clock) => ({
      title: (lang === "bn" && p.nameBn) || p.nameEn,
      body: fill(p.pending ? TEXT[lang].portalWaiting : TEXT[lang].portal, { time: clock(p.at) }),
      tag: `portal-${p.id}`,
      url: p.pending ? "/attendance/corrections" : "/attendance",
    })).catch((err) => this.opts.logger.warn({ err }, "punch alerts failed"));
  }

  /** A test alert to one person's devices. */
  async test(userId: number): Promise<{ sent: number; failed: number }> {
    return this.deliver(eq(pushSubscriptions.userId, userId), (lang) => ({ title: TEXT[lang].test, body: TEXT[lang].testBody, tag: "test", url: "/account" }));
  }

  /** To every active owner, admin and HR person who turned alerts on. */
  private toStaff(message: (lang: Lang, clock: (at: Date) => string) => PushMessage) {
    return this.deliver(undefined, message);
  }

  private async deliver(where: ReturnType<typeof eq> | undefined, message: (lang: Lang, clock: (at: Date) => string) => PushMessage) {
    const { db, logger } = this.opts;
    const subs = await db
      .select({ s: pushSubscriptions })
      .from(pushSubscriptions)
      .innerJoin(users, eq(users.id, pushSubscriptions.userId))
      .where(and(eq(users.active, true), inArray(users.role, [...ROLES]), where));
    if (subs.length === 0) return { sent: 0, failed: 0 };
    const [company] = await db.select({ timeZone: companySettings.timeZone, timeFormat: companySettings.timeFormat }).from(companySettings).limit(1);
    const clock = (at: Date) => clockText(at, company?.timeZone ?? "Asia/Dhaka", company?.timeFormat ?? "12h");
    const keys = await this.keys();
    let sent = 0;
    let failed = 0;
    await Promise.all(
      subs.map(async ({ s }) => {
        try {
          await this.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message(s.lang, clock)), {
            vapidDetails: { subject: SUBJECT, ...keys },
            TTL: 6 * 60 * 60,
            urgency: "high",
            timeout: 15_000,
          });
          sent++;
          await db.update(pushSubscriptions).set({ lastSentAt: new Date() }).where(eq(pushSubscriptions.id, s.id));
        } catch (err) {
          failed++;
          const status = (err as { statusCode?: number }).statusCode;
          // The browser unsubscribed, or the app was removed: forget this device.
          if (status === 404 || status === 410) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
          else logger.warn({ err, status, endpoint: new URL(s.endpoint).host }, "push alert not delivered");
        }
      }),
    );
    return { sent, failed };
  }
}
