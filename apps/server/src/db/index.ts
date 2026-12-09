import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema.js";

export function createDatabase(url: string) {
  // Notices such as "already exists, skipping" from migrations are not worth logging.
  // A few connections are plenty for one company. Idle ones close after a minute and every one
  // is renewed after half an hour, so PostgreSQL does not keep memory for work long finished.
  const client = postgres(url, { max: 6, idle_timeout: 60, max_lifetime: 30 * 60, onnotice: () => undefined });
  const db = drizzle(client, { schema });
  return { db, client };
}

export type Database = ReturnType<typeof createDatabase>["db"];

/** apps/server/drizzle, found from both src/db/index.ts (development) and dist/main.mjs (built). */
const here = path.dirname(fileURLToPath(import.meta.url));
const defaultMigrations =
  [path.resolve(here, "../../drizzle"), path.resolve(here, "../drizzle")].find((dir) => existsSync(path.join(dir, "meta"))) ??
  path.resolve(here, "../../drizzle");

export async function runMigrations(db: Database, migrationsFolder = process.env.MIGRATIONS_DIR ?? defaultMigrations) {
  await migrate(db, { migrationsFolder });
}
