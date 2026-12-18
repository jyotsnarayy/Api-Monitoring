import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { metricsEndpoint } from "../../shared/observability/metrics.js";
import { stopTelemetry } from "../../shared/config/telemetry.js";
import { pathToFileURL } from "node:url";
import config from "../../shared/config/env.js";
import logger from "../../shared/config/logger.js";
import mongodb from "../../shared/config/mongodb.js";
import rabbitmq from "../../shared/config/rabbitmq.js";
import ApiHit from "../../shared/models/ApiHits.js";
import ResponseFormatter from "../../shared/utils/ResponseFormatter.js";
import ProcessorWorker from "./ProcessorWorker.js";

async function startWorker() {
  let server: Server | undefined;
  let shutdownPromise: Promise<void> | undefined;
  const worker = new ProcessorWorker({ onFailure: () => { void shutdown(1); } });

  function shutdown(exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      logger.info("Processor shutting down");
      const timeout = setTimeout(() => process.exit(1), 30000).unref();
      try {
        await worker.stop();
        if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
        const closed = await Promise.allSettled([rabbitmq.close(), mongodb.disconnect(), stopTelemetry()]);
        process.exitCode = closed.some(result => result.status === "rejected") ? 1 : exitCode;
      } catch {
        await Promise.allSettled([rabbitmq.close(), mongodb.disconnect(), stopTelemetry()]);
        process.exitCode = 1;
      } finally {
        clearTimeout(timeout);
      }
    })();
    return shutdownPromise;
  }

  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });

  try {
    await mongodb.connect();
    await ApiHit.init();
    await worker.start();
    const app = express();
    metricsEndpoint(app);
    app.get("/health/live", (req, res) => res.json(ResponseFormatter.success({ status: "alive" })));
    app.get("/health/ready", async (req, res) => {
      try {
        if (!worker.isReady() || mongodb.getConnection()?.readyState !== 1) throw new Error("Not ready");
        await mongodb.getConnection()!.db!.admin().ping();
        res.json(ResponseFormatter.success({ status: "ready" }));
      } catch {
        res.status(503).json(ResponseFormatter.error("Processor unavailable", 503));
      }
    });
    server = app.listen(config.processor.port, () => {
      logger.info("Processor started", { port: (server!.address() as AddressInfo).port });
    });
    server.on("error", () => { void shutdown(1); });
  } catch {
    logger.error("Processor startup failed");
    await shutdown(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startWorker();
}
