/**
 * Events for other software: recorded in integration_events (readable at /api/v1/events)
 * and posted to webhooks, signed the Standard Webhooks way (https://www.standardwebhooks.com).
 *
 * A delivery that fails is tried again with growing gaps for about three days. A webhook
 * that has not accepted anything in that time is turned off, and an owner can turn it on again.
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, asc, eq, lt, lte, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { Database } from "../db/index.js";
import { apiKeys, integrationEvents, webhookDeliveries, webhooks } from "../db/schema.js";
import type { DeviceGateway } from "../devices/gateway.js";
import type { DeviceRecord } from "../devices/store.js";
import { decryptSetting, encryptSetting } from "../notify/secret.js";
import { APP_VERSION } from "../version.js";
import { deviceOut, employeeBasic, leaveRequestOut, listPunches, loadEmployee, payrollRunSummary } from "./data.js";
import { TEST_EVENT, type EventType } from "./events.js";

/** Gaps between tries after the first one fails, as suggested by Standard Webhooks (about 3 days in all). */
export const RETRY_SECONDS = [5, 300, 1800, 7200, 18000, 36000, 50400, 72000, 86400];
const TIMEOUT_MS = 15_000;
const KEEP_DAYS = 30;

/* ------------------------------------------------------------------ */
/* Keys and secrets                                                     */
/* ------------------------------------------------------------------ */

export const API_KEY_PREFIX = "otk_";
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function newApiKey() {
  const token = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  return { token, prefix: token.slice(0, 12), hash: sha256(token) };
}

export const newWebhookSecret = () => "whsec_" + randomBytes(32).toString("base64");

/** Standard Webhooks signature: base64 HMAC-SHA256 of "id.timestamp.body", keyed with the decoded secret. */
export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
}

/* ------------------------------------------------------------------ */
/* Where webhooks may point                                             */
/* ------------------------------------------------------------------ */

/**
 * Addresses a webhook must never reach: this machine, link-local (cloud metadata) and
 * multicast. Office networks (192.168.x.x, 10.x.x.x) are allowed, since an ERP often runs there.
 */
export function blockedAddress(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split(".").map(Number) as [number, number];
    return a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === "::1" || v6 === "::" || v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb") || v6.startsWith("ff");
}

/** A problem with the address as written, or null. Checked when a webhook is saved. */
export function webhookUrlProblem(raw: string, allowLoopback = false): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a full address starting with https:// or http://.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "The address must start with https:// or http://.";
  if (url.username || url.password) return "Put credentials in the receiving program, not in the address.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowLoopback && (host === "localhost" || host.endsWith(".localhost") || (isIP(host) && blockedAddress(host)))) {
    return "That address points at this server itself or a reserved network, which is not allowed.";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* The service                                                          */
/* ------------------------------------------------------------------ */

export interface IntegrationsOptions {
  db: Database;
  logger: Logger;
  /** ADMIN_API_TOKEN: encrypts webhook secrets. */
  secret: string;
  /** Tests post to 127.0.0.1. Never set in production. */
  allowLoopback?: boolean;
}

type Delivery = typeof webhookDeliveries.$inferSelect;
type Hook = typeof webhooks.$inferSelect;
type Event = typeof integrationEvents.$inferSelect;

export class Integrations {
  private inUse: { value: boolean; at: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private lastPurge = 0;
  readonly allowLoopback: boolean;

  constructor(private readonly opts: IntegrationsOptions) {
    this.allowLoopback = !!opts.allowLoopback;
  }

  private get db() {
    return this.opts.db;
  }
  private get log() {
    return this.opts.logger;
  }

  encryptSecret(secret: string) {
    return encryptSetting(secret, this.opts.secret);
  }
  readSecret(stored: string) {
    return decryptSetting(stored, this.opts.secret);
  }

  /** Events are recorded only once someone has an API key or a webhook, so idle installs write nothing. */
  async enabled(): Promise<boolean> {
    if (this.inUse && Date.now() - this.inUse.at < 30_000) return this.inUse.value;
    const [row] = await this.db.execute<{ on: boolean }>(
      sql`select exists(select 1 from ${apiKeys} where ${apiKeys.revokedAt} is null) or exists(select 1 from ${webhooks} where ${webhooks.active}) as on`,
    );
    this.inUse = { value: !!row?.on, at: Date.now() };
    return this.inUse.value;
  }

  /** Call after keys or webhooks change. */
  invalidate() {
    this.inUse = null;
  }

  /** Record an event and queue it for every webhook that wants it. Never throws. */
  async emit(type: EventType, data: Record<string, unknown>): Promise<void> {
    try {
      if (!(await this.enabled())) return;
      const [event] = await this.db.insert(integrationEvents).values({ type, data }).returning({ id: integrationEvents.id });
      const hooks = await this.db
        .select({ id: webhooks.id })
        .from(webhooks)
        .where(and(eq(webhooks.active, true), sql`${webhooks.events} && ARRAY[${type}, '*']::text[]`));
      if (hooks.length) {
        await this.db.insert(webhookDeliveries).values(hooks.map((h) => ({ webhookId: h.id, eventId: event!.id })));
        this.poke();
      }
    } catch (err) {
      this.log.error({ err, type }, "could not record integration event");
    }
  }

  /** Load the current record and emit it. Fire and forget: `void ctx.integrations.emitEmployee(...)`. */
  async emitEmployee(type: "employee.created" | "employee.updated", id: number) {
    try {
      if (!(await this.enabled())) return;
      const row = await loadEmployee(this.db, id);
      if (row) await this.emit(type, employeeBasic(row));
    } catch (err) {
      this.log.error({ err, type, id }, "could not send employee event");
    }
  }

  async emitLeave(type: "leave.requested" | "leave.approved" | "leave.rejected" | "leave.cancelled", id: number) {
    try {
      if (!(await this.enabled())) return;
      const row = await leaveRequestOut(this.db, id);
      if (row) await this.emit(type, row);
    } catch (err) {
      this.log.error({ err, type, id }, "could not send leave event");
    }
  }

  async emitPayroll(type: "payroll.finalized" | "payroll.reopened", runId: number) {
    try {
      if (!(await this.enabled())) return;
      const run = await payrollRunSummary(this.db, runId);
      if (run) await this.emit(type, run);
    } catch (err) {
      this.log.error({ err, type, runId }, "could not send payroll event");
    }
  }

  /** Punches and device status from the device gateway. */
  wireGateway(gateway: DeviceGateway) {
    gateway.on("punch", (p) => {
      void (async () => {
        if (!(await this.enabled())) return;
        const [punch] = await listPunches(this.db, { after: p.id - 1, limit: 1 });
        if (punch && punch.id === p.id) await this.emit("punch.created", punch as unknown as Record<string, unknown>);
      })().catch((err) => this.log.error({ err }, "could not send punch event"));
    });
    const device = (type: "device.online" | "device.offline" | "device.discovered", online: boolean) => (d: DeviceRecord) =>
      void this.emit(type, deviceOut(d, online));
    gateway.on("device:online", device("device.online", true));
    gateway.on("device:offline", device("device.offline", false));
    gateway.on("device:discovered", device("device.discovered", true));
  }

  /* ---------------------------- delivery ---------------------------- */

  start(intervalMs = 5_000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Deliver soon, without waiting for the next tick. */
  poke() {
    if (this.timer) setImmediate(() => void this.runDue());
  }

  private async tick() {
    await this.runDue();
    if (Date.now() - this.lastPurge > 3_600_000) {
      this.lastPurge = Date.now();
      await this.purge().catch((err) => this.log.warn({ err }, "could not remove old integration events"));
    }
  }

  /** Remove events (and their deliveries) older than 30 days. */
  async purge(now = new Date()) {
    await this.db.delete(integrationEvents).where(lt(integrationEvents.occurredAt, new Date(now.getTime() - KEEP_DAYS * 86_400_000)));
  }

  /** Send every delivery that is due. Returns how many were tried. */
  async runDue(): Promise<number> {
    if (this.running) {
      this.again = true;
      return 0;
    }
    this.running = true;
    let tried = 0;
    try {
      for (let round = 0; round < 20; round++) {
        this.again = false;
        const due = await this.db
          .select({ d: webhookDeliveries, hook: webhooks, event: integrationEvents })
          .from(webhookDeliveries)
          .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
          .innerJoin(integrationEvents, eq(integrationEvents.id, webhookDeliveries.eventId))
          .where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, new Date())))
          .orderBy(asc(webhookDeliveries.id))
          .limit(50);
        const byHook = new Map<number, typeof due>();
        for (const row of due) byHook.set(row.hook.id, [...(byHook.get(row.hook.id) ?? []), row]);
        let skipped = 0;
        // Webhooks in parallel; each one's deliveries in order, stopping at its first failure.
        await Promise.all(
          [...byHook.values()].map(async (rows) => {
            for (let i = 0; i < rows.length; i++) {
              const r = rows[i]!;
              tried++;
              const ok = await this.attempt(r.d, r.hook, r.event);
              if (!ok) {
                skipped += rows.length - i - 1;
                break;
              }
            }
          }),
        );
        if (!this.again && (due.length < 50 || skipped > 0)) break;
      }
    } catch (err) {
      this.log.error({ err }, "webhook delivery run failed");
    } finally {
      this.running = false;
    }
    return tried;
  }

  /** One try. True when the receiver accepted it (or it can never be sent). */
  async attempt(d: Delivery, hook: Hook, event: Event, options: { noRetry?: boolean } = {}): Promise<boolean> {
    const id = `evt_${event.id}`;
    const body = JSON.stringify({ id, type: event.type, timestamp: event.occurredAt.toISOString(), data: event.data });
    const attempts = d.attempts + 1;
    const now = new Date();
    const finish = async (result: { ok: boolean; status?: number; response?: string; error?: string; ms?: number; final?: boolean }) => {
      const last = result.final || options.noRetry || attempts > RETRY_SECONDS.length;
      const status = result.ok ? "delivered" : last ? "failed" : "pending";
      await this.db
        .update(webhookDeliveries)
        .set({
          status,
          attempts,
          lastAttemptAt: now,
          nextAttemptAt: status === "pending" ? new Date(now.getTime() + RETRY_SECONDS[attempts - 1]! * 1000) : now,
          responseStatus: result.status ?? null,
          responseBody: result.response ?? null,
          error: result.error ?? null,
          durationMs: result.ms ?? null,
        })
        .where(eq(webhookDeliveries.id, d.id));
      if (result.ok) {
        await this.db.update(webhooks).set({ lastSuccessAt: now }).where(eq(webhooks.id, hook.id));
      } else if (!result.final) {
        await this.db.update(webhooks).set({ lastFailureAt: now }).where(eq(webhooks.id, hook.id));
      }
      // Nothing accepted since this event happened, three days ago: stop sending.
      if (status === "failed" && !options.noRetry && hook.active && event.type !== TEST_EVENT && (!hook.lastSuccessAt || hook.lastSuccessAt < d.createdAt)) {
        await this.db
          .update(webhooks)
          .set({ active: false, disabledReason: "Turned off after failing for three days. Fix the receiving end, then turn it on again.", updatedAt: now })
          .where(eq(webhooks.id, hook.id));
        this.invalidate();
        this.log.warn({ webhook: hook.id, url: hook.url }, "webhook turned off after repeated failures");
      }
      return result.ok;
    };

    if (!hook.active) return finish({ ok: false, error: "The webhook is turned off.", final: true }).then(() => true);
    const secret = this.readSecret(hook.secretEnc);
    if (!secret) return finish({ ok: false, error: "The signing secret cannot be read (the server key changed). Make a new secret.", final: true }).then(() => true);
    const problem = await this.addressProblem(hook.url);
    if (problem) return finish({ ok: false, error: problem });

    const timestamp = Math.floor(now.getTime() / 1000);
    const started = Date.now();
    try {
      const res = await fetch(hook.url, {
        method: "POST",
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "content-type": "application/json",
          "user-agent": `OpenTipsoi-Webhooks/${APP_VERSION}`,
          "webhook-id": id,
          "webhook-timestamp": String(timestamp),
          "webhook-signature": signWebhook(secret, id, timestamp, body),
        },
      });
      const response = (await res.text().catch(() => "")).slice(0, 1000);
      const ms = Date.now() - started;
      if (res.status >= 200 && res.status < 300) return finish({ ok: true, status: res.status, response, ms });
      const error =
        res.status >= 300 && res.status < 400
          ? `Redirected to ${res.headers.get("location") ?? "another address"}. Redirects are not followed: use the final address.`
          : `The receiver answered ${res.status}.`;
      return finish({ ok: false, status: res.status, response, error, ms });
    } catch (err) {
      const e = err as Error & { cause?: { code?: string; message?: string } };
      const error = e.name === "TimeoutError" ? `No answer within ${TIMEOUT_MS / 1000} seconds.` : `Could not connect: ${e.cause?.code ?? e.cause?.message ?? e.message}`;
      return finish({ ok: false, error, ms: Date.now() - started });
    }
  }

  /** Checked before every send, since a name can point somewhere new. */
  private async addressProblem(raw: string): Promise<string | null> {
    const problem = webhookUrlProblem(raw, this.allowLoopback);
    if (problem) return problem;
    if (this.allowLoopback) return null;
    const host = new URL(raw).hostname.replace(/^\[|\]$/g, "");
    if (isIP(host)) return null;
    try {
      const found = await lookup(host, { all: true });
      if (found.some((a) => blockedAddress(a.address))) return "The address resolves to this server or a reserved network, which is not allowed.";
      return null;
    } catch {
      return `Could not find ${host}. Check the address.`;
    }
  }

  /** Send a test event now, without retries, and report what happened. */
  async sendTest(webhookId: number) {
    const [hook] = await this.db.select().from(webhooks).where(eq(webhooks.id, webhookId));
    if (!hook) return null;
    const [company] = await this.db.execute<{ name: string }>(sql`select name from company_settings limit 1`);
    const [event] = await this.db
      .insert(integrationEvents)
      .values({ type: TEST_EVENT, data: { message: "This is a test from OpenTipsoi.", company: company?.name ?? null, webhook: hook.name } })
      .returning();
    const [delivery] = await this.db.insert(webhookDeliveries).values({ webhookId: hook.id, eventId: event!.id }).returning();
    await this.attempt(delivery!, { ...hook, active: true }, event!, { noRetry: true });
    const [after] = await this.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delivery!.id));
    return after!;
  }

  /** Queue a delivery again from the start. */
  async resend(deliveryId: number) {
    const [row] = await this.db
      .update(webhookDeliveries)
      .set({ status: "pending", attempts: 0, nextAttemptAt: new Date(), error: null })
      .where(eq(webhookDeliveries.id, deliveryId))
      .returning();
    if (row) this.poke();
    return row ?? null;
  }
}
