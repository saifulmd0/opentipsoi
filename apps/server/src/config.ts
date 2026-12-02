import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const defaultWebRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  DATABASE_URL: z.string().url(),
  /**
   * Separate port for Tipsoi devices (ws://host:8088). 0 turns it off, for hosting
   * services that give the app a single HTTPS port; devices then use DEVICE_PATH.
   */
  DEVICE_PORT: z.coerce.number().int().min(0).max(65535).default(8088),
  /** Devices can always connect on the main web port under this path, e.g. wss://app.example.com/device. */
  DEVICE_PATH: z.string().regex(/^\/[A-Za-z0-9_\-/]*[A-Za-z0-9_-]$/, "must look like /device").default("/device"),
  DEVICE_HOST: z.string().default("0.0.0.0"),
  /** Optional secret path: devices then use ws://host:port/<secret>. */
  DEVICE_PATH_SECRET: z.string().regex(/^[A-Za-z0-9_-]{16,}$/, "use 16+ letters, digits, - or _").optional(),
  DEVICE_IDLE_TIMEOUT_SECONDS: z.coerce.number().int().min(30).default(120),
  /** Minutes east of UTC for newly discovered devices (360 = Asia/Dhaka). */
  DEFAULT_DEVICE_UTC_OFFSET_MINUTES: z.coerce.number().int().min(-720).max(840).default(360),
  AUTO_APPROVE_DEVICES: bool,
  /**
   * Trust X-Forwarded-For/-Proto from a reverse proxy: "true" for any (hosting services), or the
   * proxy's own addresses, comma-separated (e.g. 172.17.0.4), so nobody else can fake them.
   */
  TRUST_PROXY: z
    .string()
    .default("false")
    .transform((v): boolean | string[] => {
      const t = v.trim();
      if (["", "false", "0"].includes(t)) return false;
      if (["true", "1"].includes(t)) return true;
      return t.split(",").map((a) => a.trim()).filter(Boolean);
    }),
  /** Back up the database every night into the data folder (for routers without the backup container). */
  NIGHTLY_BACKUPS: bool,
  /** Check GitHub for new versions. */
  UPDATE_CHECK: z
    .enum(["true", "false", "1", "0", ""])
    .default("true")
    .transform((v) => v !== "false" && v !== "0"),
  /** GitHub repository (owner/name) that new versions come from. */
  UPDATE_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** The admin API has no user accounts yet, so it listens on localhost unless told otherwise. */
  API_HOST: z.string().default("127.0.0.1"),
  ADMIN_API_TOKEN: z.string().min(24, "ADMIN_API_TOKEN must be at least 24 characters"),
  /** Built web interface to serve at /. */
  WEB_ROOT: z.string().default(defaultWebRoot),
  /** Diagnostics only: lets the owner send a single raw command to a device. Never enable in production. */
  ENABLE_RAW_COMMANDS: bool,
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Hosting services (Railway, Render, Fly.io, Heroku-style) say which port to use in PORT.
  const parsed = schema.safeParse({ ...env, API_PORT: env.API_PORT ?? env.PORT });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration (see .env.example):\n${problems}`);
  }
  return parsed.data;
}
