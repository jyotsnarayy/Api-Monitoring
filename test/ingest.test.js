import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { IngestService } from "../src/services/ingest/IngestService.js";
import { RabbitMQConnection } from "../src/shared/config/rabbitmq.js";
import { createApp } from "../src/app.js";

const settings = { windowMs: 60000, maxEvents: 2, sampleRate: 1, slowRequestMs: 1000 };
const body = { method: "GET", path: "/users/123?token=private", statusCode: 200, durationMs: 42 };
const rawKey = `am_${randomUUID()}.${"ab".repeat(32)}`;
const identity = {
  keyId: rawKey.slice(3, 39), keyHash: createHash("sha256").update(rawKey).digest("hex"),
  tenantId: "tenant", projectId: "project", apiKeyId: "key", environment: "production",
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};

function fixture(overrides = {}) {
  const published = [];
  const service = new IngestService({
    settings, repository: { resolveKey: async () => identity },
    cache: { get: async () => null, remember: async (id, value) => value },
    redis: { getClient: () => ({ eval: async () => [1, 60000] }) },
    publisher: { publishEvent: async event => published.push(event) }, ...overrides,
  });
  return { service, published };
}

test("key authentication checks secret on cache hits, expiration and revocation", async () => {
  const { service } = fixture({ cache: { get: async () => identity } });
  assert.equal((await service.authenticate(rawKey)).tenantId, "tenant");
  await assert.rejects(service.authenticate(rawKey.slice(0, -1) + "c"), { statusCode: 401 });
  await assert.rejects(service.authenticate(undefined), { statusCode: 401 });
  for (const cached of [{ revoked: true }, { ...identity, expiresAt: new Date(0).toISOString() }]) {
    await assert.rejects(fixture({ cache: { get: async () => cached } }).service.authenticate(rawKey), { statusCode: 401 });
  }
  await assert.rejects(fixture({ cache: { get: async () => { throw Error("offline"); } } }).service.authenticate(rawKey), { statusCode: 503 });
});

test("versioned events use server identity, strip bodies/headers and redact sensitive metadata", async () => {
  const { service, published } = fixture();
  const result = await service.ingest(identity, {
    ...body, tenantId: "forged", projectId: "forged", apiKeyId: "forged",
    headers: { authorization: "secret" }, requestBody: { password: "secret" },
    tags: { service: "backend", password: "secret", accessToken: "secret", email: "private@example.com" },
  });
  assert.ok(result.eventId);
  const event = published[0];
  assert.equal(event.eventVersion, 1);
  assert.equal(event.tenantId, "tenant");
  assert.equal(event.projectId, "project");
  assert.equal(event.apiKeyId, "key");
  assert.equal(event.data.path, "/users/:id");
  assert.equal(event.data.headers, undefined);
  assert.equal(event.data.requestBody, undefined);
  assert.equal(event.data.tenantId, undefined);
  assert.equal(event.data.tags.service, "backend");
  assert.equal(event.data.tags.accessToken, "[REDACTED]");
  assert.equal(event.data.tags.email, "[REDACTED]");
  assert.ok(!JSON.stringify(event).includes("secret"));
  assert.equal(event.sampleRate, 1);
});

test("invalid events and mismatched environments never reach the broker", async () => {
  const { service, published } = fixture();
  for (const event of [null, {}, { ...body, durationMs: -1 }, { ...body, statusCode: "200" }, { ...body, timestamp: "invalid" }, { ...body, environment: "testing" }]) {
    await assert.rejects(service.ingest(identity, event), { statusCode: 400 });
  }
  assert.equal(published.length, 0);
});

test("sampling preserves all errors and slow requests", async () => {
  const { service, published } = fixture({ settings: { ...settings, sampleRate: 0 } });
  assert.equal((await service.ingest(identity, body)).sampled, true);
  await service.ingest(identity, { ...body, statusCode: 500 });
  await service.ingest(identity, { ...body, durationMs: 1000 });
  assert.equal(published.length, 2);
  assert.ok(published.every(event => event.sampleRate === 1));
});

test("rate limit returns 429 with retry delay and fails closed if Redis is unavailable", async () => {
  const { service } = fixture({ redis: { getClient: () => ({ eval: async () => [3, 1500] }) } });
  await assert.rejects(service.rateLimit(identity), error => error.statusCode === 429 && error.retryAfter === 2);
  await assert.rejects(fixture({ redis: { getClient: () => { throw Error("offline"); } } }).service.rateLimit(identity), { statusCode: 503 });
});

test("existing API-key origin, IP and service restrictions are enforced", async () => {
  const restricted = { ...identity, allowedIPs: ["10.1.0.0/16"], allowedOrigins: ["https://example.com"], allowedServices: ["orders"] };
  const { service } = fixture({ cache: { get: async () => restricted } });
  await service.authenticate(rawKey, { ip: "::ffff:10.1.2.3", origin: "https://example.com" });
  await assert.rejects(service.authenticate(rawKey, { ip: "192.168.1.1", origin: "https://example.com" }), { statusCode: 403 });
  await assert.rejects(service.authenticate(rawKey, { ip: "10.1.2.3", origin: "https://other.example.com" }), { statusCode: 403 });
  await assert.rejects(service.ingest(restricted, { ...body, tags: { service: "other" } }), { statusCode: 403 });
});

test("publisher waits for confirmation and bounds pending work", async () => {
  const publisher = new RabbitMQConnection({ exchange: "test", maxPending: 1, confirmTimeoutMs: 1000 });
  let confirmation;
  publisher.connection = {};
  publisher.channel = { publish: (exchange, routingKey, content, options, callback) => {
    assert.equal(options.persistent, true);
    assert.equal(options.mandatory, true);
    confirmation = callback;
    return true;
  } };
  let complete = false;
  const pending = publisher.publishEvent({ eventId: "evt", eventType: "api.request.completed" }).then(() => { complete = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(complete, false);
  await assert.rejects(publisher.publishEvent({}), { statusCode: 503 });
  confirmation(null);
  await pending;
  assert.equal(complete, true);
});

test("publisher confirmation timeouts and circuit breaker return 503", async () => {
  const publisher = new RabbitMQConnection({ exchange: "test", maxPending: 10, confirmTimeoutMs: 10 });
  publisher.connection = {};
  publisher.channel = { publish: () => true, close: async () => {} };
  await assert.rejects(publisher.publishEvent({ eventId: "evt" }), { statusCode: 503 });
  publisher.failures = 4;
  let attempts = 0;
  publisher.channel.publish = () => { attempts++; throw Error("offline"); };
  await assert.rejects(publisher.publishEvent({}), { statusCode: 503 });
  await assert.rejects(publisher.publishEvent({}), { statusCode: 503 });
  assert.equal(attempts, 1);
  publisher.openUntil = Date.now() - 1;
  publisher.channel.publish = (exchange, route, buffer, options, callback) => { queueMicrotask(() => callback(null)); return true; };
  await publisher.publishEvent({});
  assert.equal(publisher.openUntil, 0);
});

test("HTTP ingestion enforces the 64KB limit and propagates broker failure", async () => {
  const { service } = fixture({ publisher: { publishEvent: async () => { throw Object.assign(Error("offline"), { statusCode: 503 }); } } });
  const server = createApp({ ingestService: service }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1/events`;
  const send = payload => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-api-key": rawKey }, body: JSON.stringify(payload) });
  try {
    assert.equal((await send(body)).status, 503);
    assert.equal((await send({ ...body, extra: "x".repeat(65536) })).status, 413);
    assert.equal((await send({ ...body, statusCode: 700 })).status, 400);
    const malformed = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-api-key": rawKey }, body: '{"password":"private"' });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).message, "Malformed JSON body");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
