import type { Request, Response, NextFunction, Express } from "express";
import { Registry, Counter, Histogram, Gauge, collectDefaultMetrics } from "prom-client";
import { timingSafeEqual } from "node:crypto";
import config from "../config/env.js";

export const registry = new Registry();
registry.setDefaultLabels({ service: process.env.OTEL_SERVICE_NAME || "api-monitor" });
collectDefaultMetrics({ register: registry });
const counter = <L extends string>(name: string, help: string, labelNames: L[] = []) => new Counter({ name, help, labelNames, registers: [registry] });
const histogram = <L extends string>(name: string, help: string, labelNames: L[] = []) => new Histogram({ name, help, labelNames, buckets: [.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5, 10], registers: [registry] });
export const metrics = {
  http: counter("http_requests_total", "HTTP requests by route template and status", ["method", "route", "status"]),
  httpDuration: histogram("http_request_duration_seconds", "HTTP request duration", ["method", "route"]),
  ingest: counter("ingest_events_total", "Ingestion outcomes", ["result"]),
  publish: counter("events_published_total", "Confirmed event publication outcomes", ["result"]),
  cache: counter("api_key_cache_total", "API key cache lookups", ["result"]),
  processor: counter("processor_events_total", "Processor outcomes", ["result"]),
  processorDuration: histogram("processor_duration_seconds", "Event processing duration"),
  aggregation: counter("aggregation_runs_total", "Aggregation sweep outcomes", ["result"]),
  aggregationDuration: histogram("aggregation_duration_seconds", "Aggregation sweep duration"),
  postgresDuration: histogram("postgres_query_duration_seconds", "PostgreSQL query duration"),
  alertEvaluations: counter("alert_evaluations_total", "Alert transitions and failures", ["result"]),
  deadLetters: counter("dead_letter_actions_total", "Dead letter operations", ["result"]),
  queueDepth: new Gauge({ name: "rabbitmq_queue_depth", help: "Ready messages in monitoring queues", labelNames: ["queue"], registers: [registry] }),
  archivedPending: new Gauge({ name: "dead_letters_pending", help: "Archived failed events awaiting action", registers: [registry] }),
};

export function observeHTTP(req: Request, res: Response, next: NextFunction) {
  if (req.path === "/metrics") return next();
  const start = performance.now();
  res.once("finish", () => {
    const route = typeof req.route?.path === "string" ? req.route.path : "unmatched";
    const method = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].includes(req.method) ? req.method : "OTHER";
    metrics.http.inc({ method, route, status: String(res.statusCode) });
    metrics.httpDuration.observe({ method, route }, (performance.now() - start) / 1000);
  });
  next();
}

export function metricsEndpoint(app: Express) {
  app.get("/metrics", async (req, res) => {
    const token = config.metricsToken;
    const supplied = req.headers.authorization || "";
    const expected = `Bearer ${token}`;
    if (!token || Buffer.byteLength(supplied) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      return res.status(401).json({ success: false, message: "Metrics authentication required" });
    }
    res.set("Content-Type", registry.contentType);
    res.set("Cache-Control", "no-store");
    res.send(await registry.metrics());
  });
}
