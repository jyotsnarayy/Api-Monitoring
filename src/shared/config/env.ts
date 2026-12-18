import dotenv from "dotenv";

dotenv.config();

const config = {
  // Server
  node_env: process.env.NODE_ENV || "development",
  port: parseInt(process.env.PORT || "3000", 10),

  //Mongodb
  mongo: {
    uri: process.env.MONGO_URI || "mongodb://localhost:27017/api_monitoring?directConnection=true&replicaSet=rs0",
    dbName: process.env.MONGO_DB_NAME || "api_monitoring",
  },

  //postgreSQL
  postgres: {
    host: process.env.PG_HOST || "localhost",
    port: parseInt(process.env.PG_PORT || "5432", 10),
    database: process.env.PG_DATABASE || "api_monitoring",
    user: process.env.PG_USER || "postgres",
    password: process.env.PG_PASSWORD || "postgres",
  },

  redis: { url: process.env.REDIS_URL || "redis://localhost:6380" },

  ingest: {
    windowMs: Number(process.env.INGEST_RATE_WINDOW_MS || 60000),
    maxEvents: Number(process.env.INGEST_RATE_MAX_EVENTS || 1000),
    sampleRate: Number(process.env.INGEST_SAMPLE_RATE ?? 1),
    slowRequestMs: Number(process.env.INGEST_SLOW_REQUEST_MS || 1000),
  },

  //rabbitMQ
  rabbitmq: {
    url: process.env.RABBITMQ_URL || "amqp://localhost:5672",
    queue: process.env.RABBITMQ_QUEUE || "api_hits",
    exchange: process.env.RABBITMQ_EVENT_EXCHANGE || "api.events.exchange",
    confirmTimeoutMs: Number(process.env.RABBITMQ_CONFIRM_TIMEOUT_MS || 5000),
    maxPending: Number(process.env.RABBITMQ_MAX_PENDING || 100),
    retryDelays: (process.env.RABBITMQ_RETRY_DELAYS_MS || "10000,30000,120000").split(",").map(Number),
  },

  metricsToken: process.env.METRICS_TOKEN || (process.env.NODE_ENV === "production" ? undefined : "local-monitoring-token"),
  operations: {
    port: Number(process.env.OPERATIONS_PORT || 8083),
    intervalMs: Number(process.env.OPERATIONS_INTERVAL_MS || 15000),
  },

  aggregator: {
    port: Number(process.env.AGGREGATOR_PORT || 8082),
    intervalMs: Number(process.env.AGGREGATOR_INTERVAL_MS || 15000),
    batchSize: Number(process.env.AGGREGATOR_BATCH_SIZE || 1000),
  },

  processor: {
    port: Number(process.env.PROCESSOR_PORT || 8081),
    prefetch: Number(process.env.PROCESSOR_PREFETCH || 20),
  },

  //Jwt
  jwt: {
    secret: process.env.JWT_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN || "24h",
  },

  // Rate Limit
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || "900000", 10), // 15 minutes
    maxRequest: parseInt(process.env.RATE_LIMIT_MAX_REQUEST || "1000", 10), //1000 req / 15min per IP
  },
};

for (const value of [config.ingest.windowMs, config.ingest.maxEvents, config.rabbitmq.confirmTimeoutMs, config.rabbitmq.maxPending, config.processor.prefetch, config.aggregator.intervalMs, config.aggregator.batchSize, config.operations.intervalMs, ...config.rabbitmq.retryDelays]) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Invalid ingestion limit configuration");
}
if (!Number.isFinite(config.ingest.sampleRate) || config.ingest.sampleRate < 0 || config.ingest.sampleRate > 1 ||
    !Number.isFinite(config.ingest.slowRequestMs) || config.ingest.slowRequestMs < 0) {
  throw new Error("Invalid sampling configuration");
}


export default config;
