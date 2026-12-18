import test from "node:test";
import assert from "node:assert/strict";
import { AlertService, pagination } from "../src/services/operations/AlertService.js";
import { DeadLetterService } from "../src/services/operations/DeadLetterService.js";
import DeadLetterWorker from "../src/services/operations/DeadLetterWorker.js";
import { createApp } from "../src/app.js";

const tenant = "aaaaaaaaaaaaaaaaaaaaaaaa", project = "bbbbbbbbbbbbbbbbbbbbbbbb", id = "a".repeat(64);
const user = { _id: "cccccccccccccccccccccccc", clientId: tenant, role: "client_admin", permissions: { canViewAnalytics: true } };
const projects = { findById: async (clientId, projectId) => clientId === tenant && projectId === project ? {} : null };
const authorization = new AlertService({}, projects);
const envelope = { eventId: "evt", eventType: "api.request.completed", eventVersion: 1, tenantId: tenant, projectId: project,
  apiKeyId: "cccccccccccccccccccccccc", occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(), sampleRate: 1,
  data: { method: "GET", path: "/orders", statusCode: 500, durationMs: 100, environment: "production" } };

test("alerts require sustained complete buckets and sufficient traffic", () => {
  const start = new Date("2026-10-18T00:00:00Z");
  const rule = { metric: "error_rate", operator: "gt", threshold: 5, durationMinutes: 2, minRequests: 10 };
  const rows = [0, 1].map(index => ({ bucket_start: new Date(start.getTime() + index * 60000), request_count: 100, error_count: 10, latency_sum: 10000, p95: 200 }));
  assert.equal(authorization.condition(rule, rows, start).condition, true);
  assert.equal(authorization.condition(rule, rows.slice(0, 1), start).condition, false);
  assert.equal(authorization.condition(rule, [{ ...rows[0], request_count: 1 }, rows[1]], start).condition, false);
  assert.equal(authorization.condition({ ...rule, metric: "request_count", operator: "lt", threshold: 1 }, [], start).condition, true);
});

test("alert creation ignores caller ownership and state fields", async () => {
  const alerts = new AlertService({ create: async (clientId, projectId, userId, body) => {
    assert.equal(clientId, tenant); assert.equal(projectId, project); assert.equal(userId, user._id);
    assert.equal(body.clientId, undefined); assert.equal(body.enabled, undefined); assert.equal(body.condition, undefined);
    return { _id: "rule", ...body, enabled: true };
  } }, projects);
  await alerts.create(user, project, { name: "Errors", metric: "error_rate", operator: "gt", threshold: 5, clientId: project, enabled: false, condition: true });
  await assert.rejects(alerts.create({ ...user, role: "client_viewer" }, project, {}), { statusCode: 403 });
  await assert.rejects(alerts.create(user, project, { name: "Bad", metric: "error_rate", operator: "gt", threshold: 101 }), { statusCode: 400 });
  assert.throws(() => pagination({ page: ["1"] }), { statusCode: 400 });
});

test("DLQ replay publishes only valid owned envelopes and waits for confirmation", async () => {
  const actions = [];
  const item = { _id: id, payload: Buffer.from(JSON.stringify(envelope)) };
  const data = { find: async () => item, claim: async () => item, finish: async (item, success) => actions.push(success) };
  const dlq = new DeadLetterService(data, authorization, { publishEvent: async event => { assert.equal(event.tenantId, tenant); actions.push("published"); } });
  assert.equal((await dlq.replay(user, project, id)).status, "replayed");
  assert.deepEqual(actions, ["published", true]);
  const failed = new DeadLetterService(data, authorization, { publishEvent: async () => { throw Error("offline"); } });
  await assert.rejects(failed.replay(user, project, id), { statusCode: 503 });
  assert.equal(actions.at(-1), false);
  await assert.rejects(dlq.replay({ ...user, role: "client_viewer" }, project, id), { statusCode: 403 });
  item.payload = Buffer.from("invalid JSON");
  await assert.rejects(dlq.replay(user, project, id), { statusCode: 400 });
  const detail = await dlq.detail(user, project, id);
  assert.equal(detail.payload, undefined);
  assert.equal(detail.replayable, false);
});

test("DLQ archive failures leave the original message unacknowledged", async () => {
  const actions = [];
  const worker = new DeadLetterWorker({ settings: { queue: "events" } }, { archive: async () => { throw Error("MongoDB down"); } }, () => actions.push("failed"));
  worker.channel = { ack: () => actions.push("ack"), close: async () => actions.push("close") };
  await worker.archive({ content: Buffer.from("poison"), properties: {} });
  assert.deepEqual(actions, ["failed", "close"]);
});

test("metrics require a token and do not expose request IDs as labels", async () => {
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/random-private-id`);
    assert.equal((await fetch(`${base}/metrics`)).status, 401);
    assert.equal((await fetch(`${base}/metrics`, { headers: { authorization: "Bearer wrong" } })).status, 401);
    const response = await fetch(`${base}/metrics`, { headers: { authorization: `Bearer ${process.env.METRICS_TOKEN || "local-monitoring-token"}` } });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes("http_requests_total"));
    assert.ok(!text.includes("random-private-id"));
    assert.ok(!text.includes("password"));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
