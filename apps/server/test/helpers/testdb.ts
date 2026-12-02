import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { runMigrations } from "../../src/db/index.js";
import * as schema from "../../src/db/schema.js";

/**
 * Tests that need PostgreSQL use TEST_DATABASE_URL, or the DATABASE_URL in the
 * repository's .env with the database name changed to opentipsoi_test.
 * The database is wiped, so never point this at real data.
 */
function testDatabaseUrl(): string | null {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  try {
    const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../.env");
    const url = /^DATABASE_URL=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1]?.trim();
    if (!url) return null;
    const u = new URL(url);
    u.pathname = "/opentipsoi_test";
    return u.toString();
  } catch {
    return null;
  }
}

export const TEST_DATABASE_URL = testDatabaseUrl();

export async function databaseAvailable(): Promise<boolean> {
  if (!TEST_DATABASE_URL) return false;
  const client = postgres(TEST_DATABASE_URL, { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    await client`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await client.end({ timeout: 1 });
  }
}

/** A clean, migrated test database. */
export async function freshDatabase() {
  if (!TEST_DATABASE_URL?.includes("test")) throw new Error("refusing to wipe a database whose name does not contain 'test'");
  const client = postgres(TEST_DATABASE_URL, { max: 5, onnotice: () => {} });
  await client.unsafe("drop schema if exists drizzle cascade; drop schema if exists public cascade; create schema public;");
  const db = drizzle(client, { schema });
  await runMigrations(db);
  return { db, client };
}
