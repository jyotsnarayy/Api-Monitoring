import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { metricsEndpoint } from "../../shared/observability/metrics.js";
import { stopTelemetry } from "../../shared/config/telemetry.js";
import { pathToFileURL } from "node:url";
import config from "../../shared/config/env.js";
import mongodb from "../../shared/config/mongodb.js";
import postgres from "../../shared/config/postgres.js";
import logger from "../../shared/config/logger.js";
import ApiHit from "../../shared/models/ApiHits.js";
import ResponseFormatter from "../../shared/utils/ResponseFormatter.js";
import { migrate } from "../../../script/migrate.js";
import AggregatorService from "./AggregatorService.js";

async function startWorker() {
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;
  let work = Promise.resolve();
  let stopping = false;
  let healthy = false;
  let shutdownPromise: Promise<void> | undefined;

  function shutdown(exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    clearTimeout(timer);
    shutdownPromise = (async () => {
      const timeout = setTimeout(() => process.exit(1), 30000).unref();
      try {
        await work;
        if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
        const closed = await Promise.allSettled([postgres.close(), mongodb.disconnect(), stopTelemetry()]);
        process.exitCode = closed.some(result => result.status === "rejected") ? 1 : exitCode;
      } finally { clearTimeout(timeout); }
    })();
    return shutdownPromise;
  }

  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
  try {
    await mongodb.connect();
    await ApiHit.init();
    await migrate();
    const aggregator = new AggregatorService();
    const tick = () => {
      if (stopping) return;
      work = aggregator.runOnce().then(() => { healthy = true; }).catch(() => {
        healthy = false;
        logger.error("Aggregation failed; pending events will be retried");
      }).finally(() => { if (!stopping) timer = setTimeout(tick, config.aggregator.intervalMs); });
    };
    tick();
    const app = express();
    metricsEndpoint(app);
    app.get("/health/live", (req, res) => res.json(ResponseFormatter.success({ status: "alive" })));
    app.get("/health/ready", async (req, res) => {
      try {
        if (!healthy || stopping || mongodb.getConnection()?.readyState !== 1) throw new Error("Not ready");
        await Promise.all([postgres.query("SELECT 1"), mongodb.getConnection()!.db!.admin().ping()]);
        res.json(ResponseFormatter.success({ status: "ready" }));
      } catch { res.status(503).json(ResponseFormatter.error("Aggregator unavailable", 503)); }
    });
    server = app.listen(config.aggregator.port, () => logger.info("Aggregator started", { port: (server!.address() as AddressInfo).port }));
    server.on("error", () => { void shutdown(1); });
  } catch {
    logger.error("Aggregator startup failed");
    await shutdown(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void startWorker();
