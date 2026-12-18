import test from "node:test";
import assert from "node:assert/strict";
import { AnalyticsService } from "../src/services/analytics/AnalyticsService.js";
import { AnalyticsRepository } from "../src/services/analytics/repository/AnalyticsRepository.js";
import AggregatorService from "../src/services/aggregator/AggregatorService.js";

const tenantId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const projectId = "bbbbbbbbbbbbbbbbbbbbbbbb";
const user = { clientId: tenantId, role: "client_viewer", permissions: { canViewAnalytics: true } };
const projectRepository = { findById: async (client, project) => client === tenantId && project === projectId ? {} : null };

test("analytics validates scope, project ownership, time ranges and pagination", async () => {
  const service = new AnalyticsService({}, projectRepository);
  const scope = await service.scope(user, { projectId });
  assert.equal(scope.tenantId, tenantId);
  assert.equal(new Date(scope.filters.from).getUTCSeconds(), 0);
  assert.equal(scope.filters.page, 1);
  for (const query of [{}, { projectId: [] }, { projectId, limit: "101" }, { projectId, from: "invalid" }, { projectId, from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" }]) {
    await assert.rejects(service.scope(user, query), { statusCode: 400 });
  }
  await assert.rejects(service.scope({ ...user, permissions: {} }, { projectId }), { statusCode: 403 });
  await assert.rejects(service.scope(user, { projectId: tenantId }), { statusCode: 404 });
  await assert.rejects(service.scope(user, { projectId, statusCode: "500" }), { statusCode: 400 });
});

test("analytics repository rejects unscoped reads and parameterizes endpoint filters", async () => {
  let sql;
  let values;
  const repository = new AnalyticsRepository({ query: async (text, params) => { sql = text; values = params; return { rows: [] }; } });
  await assert.rejects(repository.aggregate(null, projectId, {}, "overview"), { statusCode: 403 });
  await assert.rejects(repository.event(tenantId, null, "event"), { statusCode: 403 });
  const endpoint = "/users' OR 1=1 --";
  await repository.errors(tenantId, projectId, { from: new Date().toISOString(), to: new Date().toISOString(), endpoint });
  assert.ok(!sql.includes(endpoint));
  assert.equal(values[0], tenantId);
  assert.equal(values[1], projectId);
  assert.equal(values.at(-1), endpoint);
});

test("aggregation weights sampled events and builds mergeable latency histograms", async () => {
  const source = { events: async function* () {
    yield { environment: "production", serviceName: "orders", endpoint: "/orders", method: "GET", statusCode: 200, latencyMs: 10, sampleRate: 0.5 };
    yield { environment: "production", serviceName: "orders", endpoint: "/orders", method: "GET", statusCode: 500, latencyMs: 100, sampleRate: 1 };
  } };
  const aggregator = new AggregatorService(source, {});
  const [row] = await aggregator.rows(tenantId, projectId, new Date("2026-10-18T00:00:00Z"));
  assert.equal(row.request_count, 3);
  assert.equal(row.retained_count, 2);
  assert.equal(row.success_count, 2);
  assert.equal(row.error_count, 1);
  assert.equal(row.latency_sum, 120);
  assert.equal(row.latency_min, 10);
  assert.equal(row.latency_max, 100);
  assert.deepEqual(row.status_counts, { 200: 2, 500: 1 });
  assert.equal(Object.values(row.latency_histogram).reduce((a, b) => a + b, 0), 3);
});

test("failed PostgreSQL transactions do not mark MongoDB events aggregated", async () => {
  const actions = [];
  const client = { query: async text => {
    actions.push(text);
    if (text.startsWith("SELECT pg_try")) return { rows: [{ locked: true }] };
    if (text.startsWith("INSERT")) throw Error("PostgreSQL unavailable");
    return { rows: [] };
  }, release: () => actions.push("release") };
  const source = {
    pending: async () => [{ _id: "event", timestamp: new Date() }],
    events: async function* () { yield { environment: "production", serviceName: "orders", endpoint: "/orders", method: "GET", statusCode: 200, latencyMs: 10, sampleRate: 1 }; },
    mark: async () => assert.fail("must not mark before PostgreSQL commit"),
  };
  await assert.rejects(new AggregatorService(source, { connect: async () => client }).runProject(tenantId, projectId), /PostgreSQL unavailable/);
  assert.ok(actions.includes("ROLLBACK"));
  assert.ok(!actions.includes("COMMIT"));
  assert.equal(actions.at(-1), "release");
});
