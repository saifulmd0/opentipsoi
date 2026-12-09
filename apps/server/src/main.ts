import { pino } from "pino";
import { loadConfig } from "./config.js";
import { purgeExpiredSessions } from "./auth/sessions.js";
import { createDatabase, runMigrations } from "./db/index.js";
import { PgDeviceStore } from "./db/pg-store.js";
import { DeviceGateway } from "./devices/gateway.js";
import { buildApi } from "./http/api.js";
import { LiveEvents, wireLiveEvents } from "./live.js";
import { Integrations } from "./integrations/service.js";
import { startNotifier } from "./notify/service.js";
import { PushAlerts } from "./notify/push.js";
import { DEFAULT_UPDATE_REPO } from "./updates/key.js";
import { RESTART_EXIT_CODE } from "./updates/restart.js";
import { Updater } from "./updates/service.js";
import { APP_VERSION } from "./version.js";

const config = loadConfig();
const logger = pino({
  level: config.LOG_LEVEL,
  transport: process.stdout.isTTY ? { target: "pino-pretty", options: { translateTime: "SYS:HH:MM:ss" } } : undefined,
});

const { db, client } = createDatabase(config.DATABASE_URL);
await runMigrations(db);
const store = new PgDeviceStore(db);

if (config.AUTO_APPROVE_DEVICES) {
  logger.warn("AUTO_APPROVE_DEVICES is on: any device that connects is trusted. Use only for development.");
}

const gateway = new DeviceGateway({
  store,
  logger,
  autoApprove: config.AUTO_APPROVE_DEVICES,
  idleTimeoutMs: config.DEVICE_IDLE_TIMEOUT_SECONDS * 1000,
  defaultUtcOffsetMinutes: config.DEFAULT_DEVICE_UTC_OFFSET_MINUTES,
  pathSecret: config.DEVICE_PATH_SECRET,
  trustProxy: config.TRUST_PROXY,
});
if (config.DEVICE_PORT > 0) await gateway.listen(config.DEVICE_PORT, config.DEVICE_HOST);

const live = new LiveEvents();
wireLiveEvents(gateway, store, live, logger);

const integrations = new Integrations({ db, logger: logger.child({ component: "integrations" }), secret: config.ADMIN_API_TOKEN });
integrations.wireGateway(gateway);
const push = new PushAlerts({ db, logger: logger.child({ component: "push" }) });
push.wireGateway(gateway);

const underLauncher = process.env.OPENTIPSOI_LAUNCHER === "1";
const updater = new Updater({
  db,
  logger,
  live,
  databaseUrl: config.DATABASE_URL,
  repo: config.UPDATE_REPO ?? DEFAULT_UPDATE_REPO,
  currentVersion: APP_VERSION,
  imageVersion: process.env.OPENTIPSOI_IMAGE_VERSION ?? null,
  dataDir: process.env.OPENTIPSOI_DATA ?? null,
  underLauncher,
  restart: () => void shutdown("update", RESTART_EXIT_CODE),
  nightlyBackups: config.NIGHTLY_BACKUPS,
  checkForUpdates: config.UPDATE_CHECK,
});

const api = buildApi({
  db,
  gateway,
  store,
  live,
  logger,
  adminToken: config.ADMIN_API_TOKEN,
  webRoot: config.WEB_ROOT,
  enableRawCommands: config.ENABLE_RAW_COMMANDS,
  trustProxy: config.TRUST_PROXY,
  updater,
  integrations,
  push,
});
const stopNotifier = startNotifier({ db, logger, adminToken: config.ADMIN_API_TOKEN, gateway });
const sessionCleanup = setInterval(() => void purgeExpiredSessions(db).catch(() => undefined), 3_600_000);
sessionCleanup.unref();
gateway.attach(api.server, config.DEVICE_PATH);
await api.listen({ port: config.API_PORT, host: config.API_HOST });
updater.startSchedule();
integrations.start();
// Tell the container's launcher that this version started properly.
process.send?.({ type: "ready", version: APP_VERSION });
logger.info({ version: APP_VERSION }, "OpenTipsoi started");
const secret = config.DEVICE_PATH_SECRET ? `/${config.DEVICE_PATH_SECRET}` : "";
logger.info(
  [
    "Device server address (enter one in the Tipsoi device's network menu):",
    config.DEVICE_PORT > 0 ? `  ws://<this server's address>:${config.DEVICE_PORT}${secret}` : null,
    `  ws://<this server's address>:${config.API_PORT}${config.DEVICE_PATH}${secret}  (wss:// behind HTTPS)`,
  ]
    .filter(Boolean)
    .join("\n"),
);
logger.info(
  `Web interface: http://${config.API_HOST === "0.0.0.0" ? "localhost" : config.API_HOST}:${config.API_PORT}  (on first visit it asks for the setup key: ADMIN_API_TOKEN)`,
);

let stopping = false;
async function shutdown(signal: string, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "shutting down");
  updater.stopSchedule();
  integrations.stop();
  stopNotifier();
  await api.close();
  await gateway.close();
  await client.end({ timeout: 5 });
  process.exit(exitCode);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
