import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url));

export function createDatabase(
  databasePath = process.env.DATABASE_PATH ?? "data/events.db",
) {
  const resolvedPath =
    databasePath === ":memory:" ? databasePath : resolve(databasePath);
  if (resolvedPath !== ":memory:")
    mkdirSync(resolve(resolvedPath, ".."), { recursive: true });

  const database = new DatabaseSync(resolvedPath);
  database.exec(readFileSync(schemaPath, "utf8"));
  const userColumns = database.prepare("PRAGMA table_info(users)").all();
  if (!userColumns.some((column) => column.name === "password_hash")) {
    database.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
  }
  const bookingColumns = database.prepare("PRAGMA table_info(bookings)").all();
  if (!bookingColumns.some((column) => column.name === "checked_in_at")) {
    database.exec("ALTER TABLE bookings ADD COLUMN checked_in_at TEXT");
  }
  if (!bookingColumns.some((column) => column.name === "checked_in_by")) {
    database.exec("ALTER TABLE bookings ADD COLUMN checked_in_by TEXT REFERENCES users(id)");
  }
  if (!bookingColumns.some((column) => column.name === "expires_at")) {
    database.exec("ALTER TABLE bookings ADD COLUMN expires_at TEXT");
  }
  return database;
}
