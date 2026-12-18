import { stopTelemetry } from "./shared/config/telemetry.js";
import Rule from "./shared/models/AlertRule.js";
import Incident from "./shared/models/AlertIncident.js";
import DeadLetter from "./shared/models/DeadLetter.js";
import { migrate } from "../script/migrate.js";
import logger from "./shared/config/logger.js";
import mongodb from "./shared/config/mongodb.js";
import postgres from "./shared/config/postgres.js";
import rabbitmq from "./shared/config/rabbitmq.js";
import redis from "./shared/config/redis.js";
import config from "./shared/config/env.js";

import { pathToFileURL } from "node:url";
import { createApp } from "./app.js";
import Project from "./shared/models/Project.js";
import ApiKey from "./shared/models/ApiKey.js";
import User from "./shared/models/User.js";
import Client from "./shared/models/Client.js";

async function initializeConnection() {
  try {
    if (config.node_env === "production" && !config.jwt.secret) {
      throw new Error("JWT_SECRET is required in production");
    }
    logger.info("Initialize database connections ...");

    // Connect to MongoDB
    await mongodb.connect();
    await Promise.all([User.init(), Client.init(), Project.init(), ApiKey.init(), Rule.init(), Incident.init(), DeadLetter.init()]);

    // Connect to PG;
    await postgres.testConnection();
    await migrate();

    // connect to RabbitMQ
    await rabbitmq.connect();
    await redis.connect();

    logger.info("All connections established successfully");
  } catch (error) {
    logger.error("Failed to intialize connections:", error);
    throw error;
  }
}

async function startServer() {
  try {
    await initializeConnection();

    const app = createApp();
    const server = app.listen(config.port, () => {
      logger.info(`Server started on port ${config.port}`);
      logger.info(`Environment ${config.node_env}`);
      logger.info(`Api available at:  http://localhost:${config.port}`);
    });

    let shuttingDown = false;
    const gracefulShutDown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`${signal} recevied, shutting down gracefully ...`);

      server.close(async () => {
        logger.info("HTTP server closed");

        try {
          await mongodb.disconnect();
          await postgres.close();
          await rabbitmq.close();
          await redis.close();
          await stopTelemetry();
          logger.info("All connections closed, exiting process");
          process.exit(0);
        } catch (error) {
          logger.error("Error during shutdown:", error);
          process.exit(1);
        }
      });

      setTimeout(() => {
        logger.info("Force shutdown");
        process.exit(1);
      }, 10000).unref();
    };

    process.on("SIGTERM", () => gracefulShutDown("SIGTERM"));
    process.on("SIGINT", () => gracefulShutDown("SIGINT"));

    process.on("uncaughtException", (error) => {
      logger.error("Uncaught Exception:", error);
      gracefulShutDown("uncaughtException");
    });

    process.on("unhandledRejection", (error) => {
      logger.error("unhandled Rejection at:", error);
      gracefulShutDown("unhandledRejection");
    });
  } catch (error) {
    logger.error("Failed to start server:", error);
    await Promise.allSettled([mongodb.disconnect(), postgres.close(), rabbitmq.close(), redis.close()]);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
