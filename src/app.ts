import express from "express";
import { createOperationsRouter } from "./services/operations/routes/operationsRoutes.js";
import { observeHTTP, metricsEndpoint } from "./shared/observability/metrics.js";
import { createAnalyticsRouter } from "./services/analytics/routes/analyticsRoutes.js";
import { createIngestRouter } from "./services/ingest/routes/ingestRoutes.js";
import redis from "./shared/config/redis.js";
import { createProjectRouter } from "./services/projects/routes/projectRoutes.js";
import { createAuthRouter } from "./services/auth/routes/authRoutes.js";
import helmet from "helmet";
import cors from "cors";
import logger from "./shared/config/logger.js";
import ResponseFormatter from "./shared/utils/ResponseFormatter.js";
import errorHandler from "./shared/middleware/errorHandler.js";
import mongodb from "./shared/config/mongodb.js";
import postgres from "./shared/config/postgres.js";
import rabbitmq from "./shared/config/rabbitmq.js";
import config from "./shared/config/env.js";

/*
 * Initialize Express app
 */
interface AppDependencies {
  mongodb?: typeof mongodb; postgres?: typeof postgres; rabbitmq?: typeof rabbitmq; redis?: typeof redis;
  authService?: import("./services/auth/AuthService.js").AuthService;
  projectService?: import("./services/projects/ProjectService.js").ProjectService;
  ingestService?: import("./services/ingest/IngestService.js").IngestService;
  analyticsService?: import("./services/analytics/AnalyticsService.js").AnalyticsService;
  alertService?: import("./services/operations/AlertService.js").AlertService;
  deadLetterService?: import("./services/operations/DeadLetterService.js").DeadLetterService;
}
export function createApp(dependencies: AppDependencies = { mongodb, postgres, rabbitmq }) {
const app = express();

/*
 * Middlewares
 */

app.use(observeHTTP);
metricsEndpoint(app);
app.use(helmet()); // it will protect our app from some well known web vulnerabilities by setting appropriate HTTP headers.
app.use(cors());



app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    userAgent: req.headers["user-agent"],
  });

  next();
});

app.use("/v1", createIngestRouter(dependencies.ingestService));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

/*
 * Health check endpoint
 */
app.get("/health", (req, res) => {
  res.status(200).json(
    ResponseFormatter.success(
      {
        status: "healthy",
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      },
      "Service is healthy",
    ),
  );
});

app.get("/health/live", (req, res) => {
  res.json(ResponseFormatter.success({ status: "alive" }));
});

app.get("/health/ready", async (req, res) => {
  const redisConnection = dependencies.redis || redis;
  const checks = await Promise.allSettled([
    (async () => redisConnection.getClient().ping())(),
    (dependencies.postgres || postgres).query("SELECT 1"),
    (async () => {
      const connection = (dependencies.mongodb || mongodb).getConnection();
      if (connection?.readyState !== 1) throw new Error("MongoDB unavailable");
      await connection.db!.admin().ping();
    })(),
    (async () => {
      if ((dependencies.rabbitmq || rabbitmq).getStatus() !== "connected") {
        throw new Error("RabbitMQ unavailable");
      }
      await (dependencies.rabbitmq || rabbitmq).getChannel()!.checkQueue(config.rabbitmq.queue);
    })(),
  ]);
  const names = ["redis", "postgres", "mongodb", "rabbitmq"];
  const services = Object.fromEntries(checks.map((check, index) => [
    names[index], check.status === "fulfilled" ? "ready" : "unavailable",
  ]));
  const ready = checks.every((check) => check.status === "fulfilled");
  const status = ready ? 200 : 503;
  res.status(status).json(ResponseFormatter.success(
    { status: ready ? "ready" : "unavailable", services },
    ready ? "Service is ready" : "Dependencies unavailable", status,
  ));
});

app.get("/", (req, res) => {
  res.status(200).json(
    ResponseFormatter.success(
      {
        service: "Api Hit Monitoring System",
        version: "1.0.0",
        endpoints: {
          health: "/health",
          auth: "/api/auth",
          projects: "/api/projects",
          ingest: "/v1/events",
          analytics: "/api/analytics",
        },
      },
      "Api Hit Monitoring Service",
    ),
  );
});

app.use("/api/auth", createAuthRouter(dependencies.authService));
app.use("/api/projects", createProjectRouter(dependencies.projectService, dependencies.authService));
app.use("/api/projects", createOperationsRouter(dependencies.alertService, dependencies.deadLetterService, dependencies.authService));
app.use("/api/analytics", createAnalyticsRouter(dependencies.analyticsService, dependencies.authService));

/*
 * 404 Handler
 */
app.use((req, res) => {
  res.status(404).json(ResponseFormatter.error("Endpoint not found", 404));
});


app.use(errorHandler);
return app;
}

