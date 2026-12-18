import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { pathToFileURL } from "node:url";
import config from "../../shared/config/env.js";
import mongodb from "../../shared/config/mongodb.js";
import postgres from "../../shared/config/postgres.js";
import rabbitmq from "../../shared/config/rabbitmq.js";
import logger from "../../shared/config/logger.js";
import Rule from "../../shared/models/AlertRule.js";
import Incident from "../../shared/models/AlertIncident.js";
import DeadLetter from "../../shared/models/DeadLetter.js";
import { metrics, metricsEndpoint } from "../../shared/observability/metrics.js";
import { stopTelemetry } from "../../shared/config/telemetry.js";
import projects from "../aggregator/repository/AggregationRepository.js";
import alertService from "./AlertService.js";
import DeadLetterWorker from "./DeadLetterWorker.js";

async function startWorker() {
  let server: Server | undefined, timer: NodeJS.Timeout | undefined, shutdownPromise: Promise<void> | undefined;
  let lastRetention = 0;
  let work = Promise.resolve(), stopping = false, healthy = false;
  const dlq = new DeadLetterWorker(undefined, undefined, () => { void shutdown(1); });
  function shutdown(exitCode = 0) {
    if (shutdownPromise) return shutdownPromise;
    stopping = true; clearTimeout(timer);
    shutdownPromise = (async () => {
      const timeout = setTimeout(() => process.exit(1), 30000).unref();
      try {
        await dlq.stop(); await work;
        if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
        const results = await Promise.allSettled([rabbitmq.close(), postgres.close(), mongodb.disconnect(), stopTelemetry()]);
        process.exitCode = results.some(result => result.status === "rejected") ? 1 : exitCode;
      } finally { clearTimeout(timeout); }
    })();
    return shutdownPromise;
  }
  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
  try {
    await mongodb.connect();
    await Promise.all([Rule.init(), Incident.init(), DeadLetter.init()]);
    await dlq.start();
    const tick = () => {
      if (stopping) return;
      work = (async () => {
        await alertService.evaluate();
        if (Date.now() - lastRetention > 3600000) {
          for await (const { tenantId, projectId } of projects.projects()) {
            await postgres.query("DELETE FROM api_metrics_1m WHERE tenant_id=$1 AND project_id=$2 AND bucket_start < NOW() - INTERVAL '30 days'", [tenantId, projectId]);
          }
          lastRetention = Date.now();
        }
        const names = [rabbitmq.settings.queue, `${rabbitmq.settings.queue}.dlq`, ...config.rabbitmq.retryDelays.map((_, i) => `${rabbitmq.settings.queue}.retry.${i + 1}`)];
        for (const [index, name] of names.entries()) {
          const queue = await rabbitmq.getChannel()!.checkQueue(name);
          metrics.queueDepth.set({ queue: index === 0 ? "process" : index === 1 ? "dlq" : `retry_${index - 1}` }, queue.messageCount);
        }
        metrics.archivedPending.set(await DeadLetter.countDocuments({ status: "pending" }));
        healthy = true;
      })().catch(() => { healthy = false; logger.error("Operations sweep failed; retrying later"); })
        .finally(() => { if (!stopping) timer = setTimeout(tick, config.operations.intervalMs); });
    };
    tick();
    const app = express();
    metricsEndpoint(app);
    app.get("/health/live", (req, res) => res.json({ success: true, status: "alive" }));
    app.get("/health/ready", (req, res) => {
      const ready = healthy && dlq.isReady() && mongodb.getConnection()?.readyState === 1;
      res.status(ready ? 200 : 503).json({ success: ready, status: ready ? "ready" : "unavailable" });
    });
    server = app.listen(config.operations.port, () => logger.info("Operations worker started", { port: (server!.address() as AddressInfo).port }));
    server.on("error", () => { void shutdown(1); });
  } catch { logger.error("Operations worker startup failed"); await shutdown(1); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void startWorker();
