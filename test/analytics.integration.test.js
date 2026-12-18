import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import mongoose from "mongoose";
import pg from "pg";
import config from "../src/shared/config/env.js";
import { migrate } from "../script/migrate.js";
import { AuthService } from "../src/services/auth/AuthService.js";
import userRepository from "../src/services/auth/routes/userRepository.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";
import Project from "../src/shared/models/Project.js";
import ApiHit from "../src/shared/models/ApiHits.js";
import eventRepository from "../src/services/processor/repository/EventRepository.js";
import aggregationRepository from "../src/services/aggregator/repository/AggregationRepository.js";
import AggregatorService from "../src/services/aggregator/AggregatorService.js";
import { AnalyticsRepository } from "../src/services/analytics/repository/AnalyticsRepository.js";
import { AnalyticsService } from "../src/services/analytics/AnalyticsService.js";
import { createApp } from "../src/app.js";

async function until(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail("Timed out waiting for aggregation");
}

const enabled = process.env.MONGO_TEST_URI && process.env.POSTGRES_TEST === "true";

test("real minute aggregation, late arrivals, crash recovery and analytics APIs remain tenant scoped", { skip: !enabled }, async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const schema = `analytics_test_${suffix}`;
  const admin = new pg.Pool(config.postgres);
  let pool;
  let server;
  let child;
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ ...config.postgres, options: `-c search_path=${schema}` });
    await migrate(pool);
    await migrate(pool);
    await mongoose.connect(process.env.MONGO_TEST_URI, { dbName: `analytics_test_${suffix}`, serverSelectionTimeoutMS: 10000 });
    await Promise.all([User.init(), Client.init(), Project.init(), ApiHit.init()]);
    const auth = new AuthService(userRepository, { secret: "analytics-integration-secret", expiresIn: "1h" });
    const body = { username: "admin", email: "admin@example.com", password: "StrongPass123!", organizationName: "Example", organizationSlug: "example" };
    const first = await auth.register(body);
    const second = await auth.register({ ...body, username: "other", email: "other@example.com", organizationSlug: "other" });
    const project = await Project.create({ clientId: first.organization.id, createdBy: first.user.id, name: "Orders", slug: "orders" });
    const otherProject = await Project.create({ clientId: second.organization.id, createdBy: second.user.id, name: "Other", slug: "other" });
    const emptyProject = await Project.create({ clientId: first.organization.id, createdBy: first.user.id, name: "Empty", slug: "empty" });
    const start = Math.floor(Date.now() / 60000) * 60000 - 120000;
    const baseEvent = {
      eventId: "one", eventVersion: 1, eventType: "api.request.completed", tenantId: first.organization.id,
      projectId: String(project._id), apiKeyId: new mongoose.Types.ObjectId().toString(),
      occurredAt: new Date(start + 1000).toISOString(), receivedAt: new Date().toISOString(), sampleRate: 1,
      data: { method: "GET", path: "/orders", statusCode: 200, durationMs: 10, environment: "production", tags: { service: "orders" } },
    };
    await eventRepository.persist({ ...baseEvent, sampleRate: 0.5 });
    await eventRepository.persist({ ...baseEvent, eventId: "two", data: { ...baseEvent.data, statusCode: 500, durationMs: 100 } });
    await eventRepository.persist({ ...baseEvent, eventId: "three", data: { ...baseEvent.data, statusCode: 302, durationMs: 30 } });
    await eventRepository.persist({ ...baseEvent, eventId: "four", occurredAt: new Date(start + 61000).toISOString(), data: { ...baseEvent.data, path: "/users", durationMs: 50 } });
    await eventRepository.persist({ ...baseEvent, tenantId: second.organization.id, projectId: String(otherProject._id), data: { ...baseEvent.data, durationMs: 10000 } });

    const aggregator = new AggregatorService(undefined, pool);
    await Promise.all([aggregator.runOnce(), new AggregatorService(undefined, pool).runOnce()]);
    await aggregator.runOnce();
    const initial = await pool.query("SELECT SUM(request_count) AS count FROM api_metrics_1m WHERE tenant_id=$1 AND project_id=$2", [first.organization.id, String(project._id)]);
    assert.equal(initial.rows[0].count, 5);
    assert.equal(await ApiHit.countDocuments({ clientId: first.organization.id, projectId: project._id, aggregatedAt: null }), 0);

    const analytics = new AnalyticsService(new AnalyticsRepository(pool));
    server = createApp({ authService: auth, analyticsService: analytics }).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const filters = new URLSearchParams({ projectId: String(project._id), from: new Date(start).toISOString(), to: new Date(start + 180000).toISOString() });
    const request = async (route, token = first.token, query = filters) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/analytics/${route}?${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      return { status: response.status, body: await response.json() };
    };
    const overview = await request("overview");
    assert.equal(overview.status, 200);
    const totals = overview.body.data.overview;
    assert.equal(totals.requestCount, 5);
    assert.equal(totals.retainedCount, 4);
    assert.equal(totals.errorRate, 20);
    assert.equal(totals.successRate, 80);
    assert.equal(totals.averageLatencyMs, 40);
    assert.ok(totals.p50Ms >= 30 && totals.p50Ms <= 31.5);
    assert.equal(totals.p95Ms, 100);
    assert.equal(overview.body.data.percentilesApproximate, true);
    assert.equal((await request("metrics")).body.data.metrics.length, 2);
    assert.equal((await request("endpoints")).body.data.endpoints.length, 2);
    assert.equal((await request("errors")).body.data.errors[0].statusCode, 500);
    const searched = await request("events", first.token, `${filters}&statusCode=500`);
    assert.equal(searched.body.pagination.total, 1);
    assert.equal(searched.body.data[0].eventId, "two");
    assert.equal((await request("events/two")).body.data.eventId, "two");
    assert.equal((await request("events/missing")).status, 404);
    assert.equal((await request("overview", null)).status, 401);
    for (const route of ["overview", "metrics", "endpoints", "errors", "events", "events/two"]) {
      assert.equal((await request(route, second.token)).status, 404);
    }
    assert.equal((await request("overview", first.token, `${filters}&tenantId=${second.organization.id}`)).body.data.overview.requestCount, 5);
    assert.equal((await request("overview", first.token, `${filters}&endpoint=${encodeURIComponent("/orders' OR 1=1 --")}`)).body.data.overview.requestCount, 0);
    assert.equal((await request("events", first.token, `${filters}&limit=101`)).status, 400);
    const emptyFilters = new URLSearchParams(filters);
    emptyFilters.set("projectId", String(emptyProject._id));
    assert.equal((await request("overview", first.token, emptyFilters)).body.data.overview.requestCount, 0);

    await eventRepository.persist({ ...baseEvent, eventId: "late", data: { ...baseEvent.data, statusCode: 404, durationMs: 200 } });
    const source = Object.create(aggregationRepository);
    source.mark = async () => { throw Error("Simulated crash after SQL commit"); };
    await assert.rejects(new AggregatorService(source, pool).runProject(first.organization.id, String(project._id)), /Simulated crash/);
    assert.equal(await ApiHit.countDocuments({ clientId: first.organization.id, eventId: "late", aggregatedAt: null }), 1);
    await aggregator.runOnce();
    const after = (await request("overview")).body.data.overview;
    assert.equal(after.requestCount, 6);
    assert.equal(after.errorCount, 2);
    await aggregator.runOnce();
    assert.equal((await request("overview")).body.data.overview.requestCount, 6);
    await User.updateOne({ _id: first.user.id }, { "permissions.canViewAnalytics": false });
    assert.equal((await request("overview")).status, 403);

    child = spawn(process.execPath, ["dist/src/services/aggregator/worker.js"], {
      env: { ...process.env, NODE_ENV: "test", AGGREGATOR_PORT: "0", AGGREGATOR_INTERVAL_MS: "100",
        MONGO_URI: process.env.MONGO_TEST_URI, MONGO_DB_NAME: `analytics_test_${suffix}`,
        PG_HOST: config.postgres.host, PG_PORT: String(config.postgres.port), PG_DATABASE: config.postgres.database,
        PG_USER: config.postgres.user, PG_PASSWORD: config.postgres.password, PGOPTIONS: `-c search_path=${schema}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", data => { output += data.toString(); });
    child.stderr.on("data", data => { output += data.toString(); });
    const port = await until(() => { assert.equal(child.exitCode, null, output); return /Aggregator started.*?"port":(\d+)/.exec(output)?.[1]; });
    await until(async () => (await fetch(`http://127.0.0.1:${port}/health/ready`)).status === 200);
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    assert.equal((await exited)[0], 0, output);
    child = null;
  } finally {
    if (child && child.exitCode === null) { const exited = once(child, "exit"); child.kill("SIGKILL"); await exited; }
    if (server) await new Promise(resolve => server.close(resolve));
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
