import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { RedisConnection } from "../src/shared/config/redis.js";
import { RabbitMQConnection } from "../src/shared/config/rabbitmq.js";
import { KeyCache } from "../src/services/ingest/KeyCache.js";
import { IngestService } from "../src/services/ingest/IngestService.js";
import { AuthService } from "../src/services/auth/AuthService.js";
import { ProjectService } from "../src/services/projects/ProjectService.js";
import userRepository from "../src/services/auth/routes/userRepository.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";
import Project from "../src/shared/models/Project.js";
import ApiKey from "../src/shared/models/ApiKey.js";
import { createApp } from "../src/app.js";

const enabled = process.env.MONGO_TEST_URI && process.env.REDIS_TEST_URL && process.env.RABBITMQ_TEST_URL;

test("real ingestion authenticates, caches, rate limits, confirms delivery and rejects revocation", { skip: !enabled }, async () => {
  const suffix = randomUUID();
  const redis = new RedisConnection(process.env.REDIS_TEST_URL);
  const cache = new KeyCache(redis, `ingest-test:${suffix}:key:`);
  const publisher = new RabbitMQConnection({
    url: process.env.RABBITMQ_TEST_URL, queue: `ingest-test.${suffix}`, exchange: `ingest-test.${suffix}`,
    confirmTimeoutMs: 5000, maxPending: 100, retryDelays: [100, 200, 300],
  });
  let server;
  let tenantId;
  let keyId;
  try {
    await mongoose.connect(process.env.MONGO_TEST_URI, { dbName: `ingest_test_${suffix}`, serverSelectionTimeoutMS: 10000 });
    await Promise.all([User.init(), Client.init(), Project.init(), ApiKey.init(), redis.connect(), publisher.connect()]);
    const auth = new AuthService(userRepository, { secret: "ingestion-integration-secret", expiresIn: "1h" });
    const registered = await auth.register({ username: "ingestadmin", email: "ingest@example.com", password: "StrongPass123!", organizationName: "Ingest", organizationSlug: "ingest" });
    const user = await userRepository.findById(registered.user.id);
    tenantId = String(user.clientId);
    const projects = new ProjectService(undefined, undefined, cache);
    const project = await projects.create(user, { name: "Orders", slug: "orders" });
    const key = await projects.createApiKey(user, project.id, { name: "Production" });
    keyId = key.keyId;
    const settings = { windowMs: 60000, maxEvents: 2, sampleRate: 1, slowRequestMs: 1000 };
    const ingest = new IngestService({ cache, redis, publisher, settings });
    server = createApp({ ingestService: ingest }).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const send = payload => fetch(`http://127.0.0.1:${server.address().port}/v1/events`, {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": key.apiKey }, body: JSON.stringify(payload),
    });
    const payload = { eventId: "integration-event", method: "POST", path: "/orders/123?password=private", statusCode: 201, durationMs: 142, tenantId: "forged", projectId: "forged", tags: { service: "orders", password: "private" }, headers: { authorization: "private" } };
    const response = await send(payload);
    assert.equal(response.status, 202);
    assert.equal((await response.json()).data.eventId, payload.eventId);
    const message = await publisher.getChannel().get(publisher.settings.queue, { noAck: false });
    assert.ok(message);
    const event = JSON.parse(message.content.toString());
    assert.equal(event.tenantId, tenantId);
    assert.equal(event.projectId, project.id);
    assert.equal(event.data.path, "/orders/:id");
    assert.equal(event.data.tags.password, "[REDACTED]");
    assert.equal(event.data.headers, undefined);
    assert.equal(message.properties.deliveryMode, 2);
    publisher.getChannel().ack(message);
    assert.ok(await cache.get(keyId));

    const cached = new IngestService({ cache, redis, publisher, settings, repository: { resolveKey: async () => assert.fail("cache hit must avoid database lookup") } });
    assert.equal((await cached.authenticate(key.apiKey)).projectId, project.id);
    const independentLimiter = new IngestService({ cache, redis, publisher, settings });
    const identity = await independentLimiter.authenticate(key.apiKey);
    await independentLimiter.rateLimit(identity);
    const limited = await send(payload);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);

    await projects.revokeApiKey(user, project.id, keyId);
    assert.equal((await ApiKey.findOne({ keyId })).isActive, false);
    assert.equal((await send(payload)).status, 401);
    assert.equal((await cache.get(keyId)).revoked, true);
    const staleLookup = await cache.remember(keyId, identity);
    assert.equal(staleLookup.revoked, true);

    const expired = await projects.createApiKey(user, project.id, { name: "Expired" });
    await ApiKey.updateOne({ keyId: expired.keyId }, { expiresAt: new Date(0) });
    await assert.rejects(ingest.authenticate(expired.apiKey), { statusCode: 401 });
    const inactive = await projects.createApiKey(user, project.id, { name: "Inactive project" });
    await Project.updateOne({ _id: project.id, clientId: user.clientId }, { isActive: false });
    await assert.rejects(ingest.authenticate(inactive.apiKey), { statusCode: 401 });

    await publisher.getChannel().unbindQueue(publisher.settings.queue, publisher.settings.exchange, "api.request.completed");
    await assert.rejects(publisher.publishEvent(event), { statusCode: 503 });
    for (let index = 0; index < publisher.settings.retryDelays.length; index++) {
      await publisher.getChannel().deleteQueue(`${publisher.settings.queue}.retry.${index + 1}`);
    }
    await publisher.getChannel().deleteQueue(publisher.settings.queue);
    await publisher.getChannel().deleteQueue(`${publisher.settings.queue}.dlq`);
    await publisher.getChannel().deleteExchange(publisher.settings.exchange);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (redis.getStatus() === "connected") {
      if (keyId) await redis.getClient().del(cache.prefix + keyId);
      if (tenantId) await redis.getClient().del(`ingest:rate:${tenantId}`);
    }
    await Promise.allSettled([redis.close(), publisher.close()]);
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
