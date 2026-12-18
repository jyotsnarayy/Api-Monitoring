import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { RabbitMQConnection } from "../src/shared/config/rabbitmq.js";
import { ProcessorService } from "../src/services/processor/ProcessorService.js";
import ProcessorWorker from "../src/services/processor/ProcessorWorker.js";
import repository from "../src/services/processor/repository/EventRepository.js";
import ApiHit from "../src/shared/models/ApiHits.js";

async function until(check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail("Timed out waiting for processing");
}

const enabled = process.env.MONGO_TEST_URI && process.env.RABBITMQ_TEST_URL;

test("real processor persists once per tenant, retries with delay, and preserves poison messages in DLQ", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const broker = new RabbitMQConnection({
    url: process.env.RABBITMQ_TEST_URL, queue: `processor-test.${suffix}`, exchange: `processor-test.${suffix}`,
    confirmTimeoutMs: 5000, maxPending: 100, retryDelays: [60, 100, 140],
  });
  const failures = [];
  let child;
  const attempts = new Map();
  const service = new ProcessorService({ persist: async event => {
    const attempt = (attempts.get(event.eventId) || 0) + 1;
    attempts.set(event.eventId, attempt);
    if (event.eventId === "exhausted" || (event.eventId === "transient" && attempt <= 2)) throw Error("Database unavailable");
    return repository.persist(event);
  } });
  const worker = new ProcessorWorker({ broker, service, prefetch: 5, onFailure: error => failures.push(error) });
  try {
    await mongoose.connect(process.env.MONGO_TEST_URI, { dbName: `processor_test_${suffix}`, serverSelectionTimeoutMS: 10000 });
    await ApiHit.init();
    await worker.start();
    const event = {
      eventId: "duplicate", eventType: "api.request.completed", eventVersion: 1,
      tenantId: new mongoose.Types.ObjectId().toString(), projectId: new mongoose.Types.ObjectId().toString(),
      apiKeyId: new mongoose.Types.ObjectId().toString(), occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(), sampleRate: 1,
      data: { method: "GET", path: "/orders/:id", statusCode: 200, durationMs: 42, environment: "production", tags: { service: "orders" } },
    };
    await Promise.all(Array.from({ length: 5 }, () => broker.publishEvent(event)));
    await until(async () => (await ApiHit.countDocuments({ clientId: event.tenantId, eventId: event.eventId })) === 1 && worker.inFlight.size === 0);
    const stored = await ApiHit.findOne({ clientId: event.tenantId, eventId: event.eventId });
    assert.equal(String(stored.projectId), event.projectId);
    assert.equal(stored.endpoint, event.data.path);
    assert.equal(stored.latencyMs, event.data.durationMs);
    assert.equal(stored.serviceName, "orders");
    await broker.publishEvent({ ...event, data: { ...event.data, durationMs: 999 } });
    await until(() => attempts.get("duplicate") === 6 && worker.inFlight.size === 0);
    const unchanged = await ApiHit.findById(stored._id);
    assert.equal(unchanged.latencyMs, 42);
    assert.equal(unchanged.updatedAt.toISOString(), stored.updatedAt.toISOString());

    const otherTenant = new mongoose.Types.ObjectId().toString();
    await broker.publishEvent({ ...event, tenantId: otherTenant });
    await until(async () => (await ApiHit.countDocuments({ eventId: "duplicate" })) === 2);

    const began = Date.now();
    await broker.publishEvent({ ...event, eventId: "transient" });
    await until(async () => await ApiHit.exists({ clientId: event.tenantId, eventId: "transient" }));
    assert.equal(attempts.get("transient"), 3);
    assert.ok(Date.now() - began >= 140);

    await broker.publishEvent({ ...event, eventId: "exhausted" });
    const failed = await until(() => broker.getChannel().get(`${broker.settings.queue}.dlq`, { noAck: false }));
    assert.equal(attempts.get("exhausted"), 4);
    assert.equal(failed.properties.headers["x-retry-count"], 3);
    assert.equal(failed.properties.headers["x-tenant-id"], event.tenantId);
    assert.equal(failed.properties.headers["x-event-id"], "exhausted");
    assert.equal(failed.properties.headers["x-original-queue"], broker.settings.queue);
    assert.ok(failed.properties.headers["x-failed-at"]);
    assert.equal(JSON.parse(failed.content.toString()).eventId, "exhausted");
    assert.equal(await ApiHit.countDocuments({ clientId: event.tenantId, eventId: "exhausted" }), 0);
    broker.getChannel().ack(failed);

    await broker.publishMessage(Buffer.from("invalid JSON"), { messageId: "poison" });
    const poison = await until(() => broker.getChannel().get(`${broker.settings.queue}.dlq`, { noAck: false }));
    assert.equal(poison.content.toString(), "invalid JSON");
    assert.equal(poison.properties.headers["x-retry-count"], 0);
    broker.getChannel().ack(poison);
    assert.equal(failures.length, 0);
    await worker.stop();
    const queue = await broker.getChannel().checkQueue(broker.settings.queue);
    assert.equal(queue.messageCount, 0);
    assert.equal(queue.consumerCount, 0);
    assert.equal(worker.isReady(), false);
    child = spawn(process.execPath, ["dist/src/services/processor/worker.js"], {
      env: {
        ...process.env, NODE_ENV: "test", PROCESSOR_PORT: "0", PROCESSOR_PREFETCH: "2",
        MONGO_URI: process.env.MONGO_TEST_URI, MONGO_DB_NAME: `processor_test_${suffix}`,
        RABBITMQ_URL: process.env.RABBITMQ_TEST_URL, RABBITMQ_QUEUE: broker.settings.queue,
        RABBITMQ_EVENT_EXCHANGE: broker.settings.exchange, RABBITMQ_RETRY_DELAYS_MS: "60,100,140",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", data => { output += data.toString(); });
    child.stderr.on("data", data => { output += data.toString(); });
    const port = await until(() => {
      assert.equal(child.exitCode, null, output);
      return /Processor started.*?"port":(\d+)/.exec(output)?.[1];
    });
    assert.equal((await fetch(`http://127.0.0.1:${port}/health/live`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health/ready`)).status, 200);
    await broker.publishEvent({ ...event, eventId: "standalone" });
    await until(() => ApiHit.exists({ clientId: event.tenantId, eventId: "standalone" }));
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const [code, signal] = await exited;
    assert.equal(code, 0, output);
    assert.equal(signal, null);
    child = null;
    const ttl = (await ApiHit.collection.indexes()).find(index => index.key.timestamp === 1 && index.expireAfterSeconds);
    assert.equal(ttl.expireAfterSeconds, 2592000);
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
    await worker.stop();
    if (broker.getChannel()) {
      for (let index = 0; index < broker.settings.retryDelays.length; index++) {
        await broker.getChannel().deleteQueue(`${broker.settings.queue}.retry.${index + 1}`);
      }
      await broker.getChannel().deleteQueue(broker.settings.queue);
      await broker.getChannel().deleteQueue(`${broker.settings.queue}.dlq`);
      await broker.getChannel().deleteExchange(broker.settings.exchange);
    }
    await broker.close();
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
