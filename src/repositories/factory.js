import { getConfig } from "../config.js";
import { createSQLiteRepository } from "./sqlite.js";
import { createTursoRepository } from "./turso.js";

/**
 * Instantiate the configured persistent repository (Turso when TURSO_DATABASE_URL is set,
 * otherwise local SQLite).
 */
export async function createConfiguredRepository({
  environment = process.env,
  databasePath,
} = {}) {
  const { tursoUrl, tursoAuthToken } = getConfig(environment);
  if (tursoUrl) {
    return createTursoRepository({ url: tursoUrl, authToken: tursoAuthToken });
  }
  return createSQLiteRepository({ databasePath });
}
