import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createClient } from "@libsql/client";

const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url));

export const SCHEMA_SQL = readFileSync(schemaPath, "utf8");

export const COLUMN_MIGRATIONS = [
  {
    table: "users",
    column: "password_hash",
    statement: "ALTER TABLE users ADD COLUMN password_hash TEXT",
  },
  {
    table: "bookings",
    column: "checked_in_at",
    statement: "ALTER TABLE bookings ADD COLUMN checked_in_at TEXT",
  },
  {
    table: "bookings",
    column: "checked_in_by",
    statement:
      "ALTER TABLE bookings ADD COLUMN checked_in_by TEXT REFERENCES users(id)",
  },
  {
    table: "bookings",
    column: "expires_at",
    statement: "ALTER TABLE bookings ADD COLUMN expires_at TEXT",
  },
  {
    table: "waitlist_entries",
    column: "requested_quantity",
    statement:
      "ALTER TABLE waitlist_entries ADD COLUMN requested_quantity INTEGER NOT NULL DEFAULT 1",
  },
  {
    table: "tickets",
    column: "share_token",
    statement: "ALTER TABLE tickets ADD COLUMN share_token TEXT",
  },
  {
    table: "tickets",
    column: "attendee_email",
    statement: "ALTER TABLE tickets ADD COLUMN attendee_email TEXT",
  },
  {
    table: "tickets",
    column: "attendee_phone",
    statement: "ALTER TABLE tickets ADD COLUMN attendee_phone TEXT",
  },
];

export function createDatabase(
  databasePath = process.env.DATABASE_PATH ?? "data/events.db",
) {
  const resolvedPath =
    databasePath === ":memory:" ? databasePath : resolve(databasePath);
  if (resolvedPath !== ":memory:")
    mkdirSync(resolve(resolvedPath, ".."), { recursive: true });

  const database = new DatabaseSync(resolvedPath);
  database.exec(SCHEMA_SQL);
  const columnsByTable = new Map();
  for (const migration of COLUMN_MIGRATIONS) {
    if (!columnsByTable.has(migration.table)) {
      columnsByTable.set(
        migration.table,
        database.prepare(`PRAGMA table_info(${migration.table})`).all(),
      );
    }
    const columns = columnsByTable.get(migration.table);
    if (!columns.some((column) => column.name === migration.column)) {
      database.exec(migration.statement);
    }
  }
  database.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS tickets_share_token_unique_idx ON tickets(share_token)",
  );
  return database;
}

/**
 * Create and initialize a libSQL/Turso client with the project schema.
 */
export async function createTursoClient({
  url = process.env.TURSO_DATABASE_URL,
  authToken = process.env.TURSO_AUTH_TOKEN,
  timeout = 5000,
} = {}) {
  if (!url) {
    throw new Error("TURSO_DATABASE_URL is required to connect to Turso");
  }
  const client = createClient({
    url,
    timeout,
    ...(authToken ? { authToken } : {}),
  });
  await client.executeMultiple(SCHEMA_SQL);
  const columnsByTable = new Map();
  for (const migration of COLUMN_MIGRATIONS) {
    if (!columnsByTable.has(migration.table)) {
      const result = await client.execute(
        `PRAGMA table_info(${migration.table})`,
      );
      columnsByTable.set(migration.table, result.rows);
    }
    const columns = columnsByTable.get(migration.table);
    if (!columns.some((column) => column.name === migration.column)) {
      await client.execute(migration.statement);
    }
  }
  await client.execute(
    "CREATE UNIQUE INDEX IF NOT EXISTS tickets_share_token_unique_idx ON tickets(share_token)",
  );
  return client;
}
