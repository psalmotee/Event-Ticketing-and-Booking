import { createServer } from "node:http";
import { createApp } from "./http/app.js";
import { config, getConfig } from "./config.js";
import { createSQLiteRepository } from "./repositories/sqlite.js";
import { createConfiguredRepository } from "./repositories/factory.js";
import { runMaintenanceJob } from "./jobs/maintenance.js";

export function startServer({
  port = config.port,
  repository,
  paymentGateway,
  environment = process.env,
} = {}) {
  const server = createServer();
  let closed = false;
  server.once("close", () => {
    closed = true;
  });

  function attachAndListen(activeRepository, ownsRepository) {
    if (closed) {
      if (ownsRepository) activeRepository.close();
      return;
    }
    server.on(
      "request",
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
  }

  if (repository !== undefined) {
    attachAndListen(repository, false);
  } else if (!getConfig(environment).tursoUrl) {
    attachAndListen(createSQLiteRepository(), true);
  } else {
    createConfiguredRepository({ environment })
      .then((activeRepository) => attachAndListen(activeRepository, true))
      .catch((error) => {
        if (server.listenerCount("error") > 0) {
          server.emit("error", error);
        } else {
          console.error("Failed to initialize Turso repository:", error);
          process.exitCode = 1;
        }
      });
  }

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
