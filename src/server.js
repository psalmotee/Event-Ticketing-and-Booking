import { createServer } from "node:http";
import { createApp } from "./http/app.js";
import { config } from "./config.js";
import { createSQLiteRepository } from "./repositories/sqlite.js";
import { runMaintenanceJob } from "./jobs/maintenance.js";

export function startServer({
  port = config.port,
  repository,
  paymentGateway,
} = {}) {
  const ownsRepository = repository === undefined;
  const activeRepository = repository ?? createSQLiteRepository();
  const server = createServer(
    createApp({ repository: activeRepository, paymentGateway }),
  );
  if (ownsRepository) server.once("close", () => activeRepository.close());
  const maintenanceTimer = setInterval(() => {
    runMaintenanceJob(activeRepository).catch((error) => {
      console.error("Maintenance job failed:", error);
    });
  }, 15_000);
  server.once("close", () => clearInterval(maintenanceTimer));
  server.listen(port, () => {
    console.log(`Event Ticketing server listening on port ${port}`);
  });
  return server;
}

if (
  process.argv[1] &&
  new URL(import.meta.url).pathname.endsWith(
    process.argv[1].replaceAll("\\", "/"),
  )
) {
  startServer();
}
