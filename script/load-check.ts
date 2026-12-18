import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import pg from "pg";
import config from "../src/shared/config/env.js";
import logger from "../src/shared/config/logger.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";
import Project from "../src/shared/models/Project.js";
import ApiKey from "../src/shared/models/ApiKey.js";
import ApiHit from "../src/shared/models/ApiHits.js";
import { AuthService } from "../src/services/auth/AuthService.js";
import users from "../src/services/auth/routes/userRepository.js";
import { ProjectService } from "../src/services/projects/ProjectService.js";
import { IngestService } from "../src/services/ingest/IngestService.js";
import { RedisConnection } from "../src/shared/config/redis.js";
import { KeyCache } from "../src/services/ingest/KeyCache.js";
import { RabbitMQConnection } from "../src/shared/config/rabbitmq.js";
import ProcessorWorker from "../src/services/processor/ProcessorWorker.js";
import AggregatorService from "../src/services/aggregator/AggregatorService.js";
import { migrate } from "./migrate.js";
import { createApp } from "../src/app.js";

const rates = (process.env.LOAD_RATES || "50,1000,5000,10000").split(",").map(Number);
if (rates.some(rate => !Number.isInteger(rate) || rate < 1 || rate > 10000)) throw Error("LOAD_RATES must contain integers from 1 to 10000");
const suffix = randomUUID().replaceAll("-", ""), schema = `load_test_${suffix}`;
const admin = new pg.Pool(config.postgres);
const redis = new RedisConnection(process.env.REDIS_TEST_URL || config.redis.url);
const cache = new KeyCache(redis, `load-test:${suffix}:key:`);
const broker = new RabbitMQConnection({ ...config.rabbitmq, url: process.env.RABBITMQ_TEST_URL || config.rabbitmq.url,
  queue: `load-test.${suffix}`, exchange: `load-test.${suffix}`, retryDelays: [100, 200, 500] });
const consumerBroker = new RabbitMQConnection(broker.settings);
const worker = new ProcessorWorker({ broker: consumerBroker, prefetch: 50, onFailure: () => { failed = true; } });
let pool: pg.Pool | undefined, server: Server | undefined, tenantId: string | undefined, keyId: string | undefined, failed = false;
const accepted = new Set<string>();
logger.level = "warn";
try {
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = new pg.Pool({ ...config.postgres, options: `-c search_path=${schema}` });
  await migrate(pool);
  await mongoose.connect(process.env.MONGO_TEST_URI || config.mongo.uri, { dbName: schema, directConnection: true });
  await Promise.all([User.init(), Client.init(), Project.init(), ApiKey.init(), ApiHit.init(), redis.connect(), broker.connect(), worker.start()]);
  const auth = new AuthService(users, { secret: randomUUID(), expiresIn: "1h" });
  const account = await auth.register({ username: "loadtest", email: "loadtest@example.test", password: "LoadTest123!", organizationName: "Isolated load test", organizationSlug: "load-test" });
  const user = await users.findById(account.user.id); if (!user) throw Error("Load-test user missing"); tenantId = String(user.clientId);
  const projects = new ProjectService();
  const project = await projects.create(user, { name: "Load test", slug: "load-test" });
  const key = await projects.createApiKey(user, project.id, { name: "Temporary load-test key" }); keyId = key.keyId;
  const ingest = new IngestService({ cache, redis, publisher: broker, settings: { ...config.ingest, maxEvents: 1000000, sampleRate: 1 } });
  const original = ingest.ingest.bind(ingest);
  ingest.ingest = async (...args) => { const result = await original(...args); accepted.add(result.eventId); return result; };
  server = createApp({ ingestService: ingest }).listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server!.once("listening", resolve));
  await mkdir("load/results", { recursive: true });
  const results = [];
  for (const rate of rates) {
    console.log(`Load phase: ${rate} events/s`);
    const path = `/tmp/api-monitor-k6-${suffix}-${rate}.json`;
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.env.K6_BIN || "k6", ["run", "--summary-export", path, "load/ingest.js"], {
        env: { ...process.env, API_KEY: key.apiKey, INGEST_URL: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/events`,
          RUN_ID: `${suffix}_${rate}`, EVENT_RATE: String(rate), DURATION: process.env.LOAD_DURATION || "3s", K6_NO_USAGE_REPORT: "true" },
        stdio: ["ignore", "ignore", "inherit"],
      });
      child.once("error", reject); child.once("exit", code => resolve(code));
    });
    const report = JSON.parse(await readFile(path, "utf8"));
    results.push({ rate, duration: process.env.LOAD_DURATION || "3s", thresholdExitCode: code, metrics: report.metrics });
  }
  const began = Date.now();
  while (Date.now() - began < 120000) {
    if (failed) break;
    const count = await ApiHit.countDocuments({ clientId: tenantId!, projectId: project.id, eventId: { $in: [...accepted] } });
    if (count === accepted.size && worker.inFlight.size === 0 && (await broker.getChannel()!.checkQueue(broker.settings.queue)).messageCount === 0) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const stored = await ApiHit.countDocuments({ clientId: tenantId!, projectId: project.id, eventId: { $in: [...accepted] } });
  await new AggregatorService(undefined, pool).runOnce();
  const sql = await pool.query("SELECT SUM(request_count) AS count FROM api_metrics_1m WHERE tenant_id=$1 AND project_id=$2", [tenantId, project.id]);
  const summary = { executedAt: new Date().toISOString(), isolated: true, rateLimitRaisedForTest: true,
    accepted: accepted.size, storedAccepted: stored, aggregated: Number(sql.rows[0].count || 0),
    drainMs: Date.now() - began, processorStopped: failed, noAcceptedEventLoss: stored === accepted.size, results };
  await writeFile("load/results/latest.json", JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify({ accepted: summary.accepted, storedAccepted: stored, aggregated: summary.aggregated, noAcceptedEventLoss: summary.noAcceptedEventLoss,
    phases: results.map(result => ({ rate: result.rate, thresholdExitCode: result.thresholdExitCode })) }));
  if (failed || !summary.noAcceptedEventLoss || results.some(result => result.thresholdExitCode !== 0)) process.exitCode = 1;
} finally {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  await worker.stop();
  await consumerBroker.close();
  if (broker.getChannel()) {
    for (let i = 1; i <= 3; i++) await broker.getChannel()!.deleteQueue(`${broker.settings.queue}.retry.${i}`);
    await broker.getChannel()!.deleteQueue(`${broker.settings.queue}.dlq`);
    await broker.getChannel()!.deleteQueue(broker.settings.queue);
    await broker.getChannel()!.deleteExchange(broker.settings.exchange);
  }
  await broker.close();
  if (redis.getStatus() === "connected") {
    if (keyId) await redis.getClient().del(cache.prefix + keyId);
    if (tenantId) await redis.getClient().del(`ingest:rate:${tenantId}`);
  }
  await redis.close();
  if (pool) await pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
