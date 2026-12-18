import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import pg from "pg";
import config from "../src/shared/config/env.js";
import { migrate } from "../script/migrate.js";
import { AuthService } from "../src/services/auth/AuthService.js";
import users from "../src/services/auth/routes/userRepository.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";
import Project from "../src/shared/models/Project.js";
import Rule from "../src/shared/models/AlertRule.js";
import Incident from "../src/shared/models/AlertIncident.js";
import DeadLetter from "../src/shared/models/DeadLetter.js";
import alertRepository from "../src/services/operations/repository/AlertRepository.js";
import deadLetterRepository from "../src/services/operations/repository/DeadLetterRepository.js";
import { AlertService } from "../src/services/operations/AlertService.js";
import { DeadLetterService } from "../src/services/operations/DeadLetterService.js";
import { AnalyticsRepository } from "../src/services/analytics/repository/AnalyticsRepository.js";
import { RabbitMQConnection } from "../src/shared/config/rabbitmq.js";
import DeadLetterWorker from "../src/services/operations/DeadLetterWorker.js";
import { createApp } from "../src/app.js";

async function until(check) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail("Timed out waiting for operations");
}
const enabled = process.env.MONGO_TEST_URI && process.env.RABBITMQ_TEST_URL && process.env.POSTGRES_TEST === "true";

test("alerts and archived DLQ operations are idempotent, scoped and recoverable", { skip: !enabled }, async () => {
  const suffix = randomUUID().replaceAll("-", ""), schema = `operations_test_${suffix}`;
  const admin = new pg.Pool(config.postgres);
  let pool, server, archive;
  const broker = new RabbitMQConnection({ url: process.env.RABBITMQ_TEST_URL, queue: `ops-test.${suffix}`, exchange: `ops-test.${suffix}`, confirmTimeoutMs: 5000, maxPending: 100, retryDelays: [50] });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ ...config.postgres, options: `-c search_path=${schema}` });
    await migrate(pool);
    await mongoose.connect(process.env.MONGO_TEST_URI, { dbName: `operations_test_${suffix}`, serverSelectionTimeoutMS: 10000 });
    await Promise.all([User.init(), Client.init(), Project.init(), Rule.init(), Incident.init(), DeadLetter.init()]);
    const auth = new AuthService(users, { secret: "operations-test-secret", expiresIn: "1h" });
    const registration = { username: "ops", email: "ops@example.test", password: "Operations123!", organizationName: "Operations", organizationSlug: "ops" };
    const first = await auth.register(registration);
    const other = await auth.register({ ...registration, username: "other", email: "other@example.test", organizationSlug: "other" });
    const user = await users.findById(first.user.id);
    const project = await Project.create({ clientId: user.clientId, createdBy: user._id, name: "API", slug: "api" });
    const alerts = new AlertService(alertRepository, undefined, new AnalyticsRepository(pool));
    const dlq = new DeadLetterService(undefined, alerts, broker);
    const rule = await alerts.create(user, String(project._id), { name: "Error rate", metric: "error_rate", operator: "gt", threshold: 5, durationMinutes: 2, minRequests: 10 });
    const end = new Date(Math.floor(Date.now() / 60000) * 60000);
    for (const offset of [2, 1]) await pool.query(`INSERT INTO api_metrics_1m (tenant_id,project_id,environment,service_name,endpoint,method,bucket_start,request_count,success_count,error_count,retained_count,latency_sum,latency_min,latency_max,latency_histogram,status_counts)
      VALUES($1,$2,'production','api','/orders','GET',$3,100,90,10,100,10000,100,100,'{"100":100}','{"200":90,"500":10}')`, [String(user.clientId), String(project._id), new Date(end.getTime() - offset * 60000)]);
    const now = new Date(end.getTime() + 16000);
    await Promise.all([alerts.evaluate(now), alerts.evaluate(now)]);
    assert.equal(await Incident.countDocuments({ clientId: user.clientId, projectId: project._id, status: "open" }), 1);
    await alerts.evaluate(now);
    assert.equal(await Incident.countDocuments({ ruleId: rule.id }), 1);
    await alerts.enabled(user, String(project._id), rule.id, { enabled: true });
    assert.equal((await Rule.findById(rule.id)).condition, true);
    await pool.query("UPDATE api_metrics_1m SET error_count=0, success_count=100 WHERE tenant_id=$1 AND project_id=$2", [String(user.clientId), String(project._id)]);
    await alerts.evaluate(new Date(end.getTime() + 76000));
    assert.equal(await Incident.countDocuments({ clientId: user.clientId, status: "open" }), 0);
    assert.equal(await Incident.countDocuments({ clientId: user.clientId, status: "resolved" }), 1);

    await broker.connect();
    archive = new DeadLetterWorker(broker);
    await archive.start();
    const event = { eventId: "failed_event", eventType: "api.request.completed", eventVersion: 1,
      tenantId: String(user.clientId), projectId: String(project._id), apiKeyId: new mongoose.Types.ObjectId().toString(),
      occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(), sampleRate: 1,
      data: { method: "GET", path: "/orders", statusCode: 500, durationMs: 100, environment: "production" } };
    const headers = { "x-failed-at": new Date().toISOString(), "x-retry-count": 3, "x-failure-reason": "Event persistence failed" };
    await broker.publishMessage(Buffer.from(JSON.stringify(event)), { headers }, "", `${broker.settings.queue}.dlq`);
    const archived = await until(() => DeadLetter.findOne({ clientId: user.clientId, projectId: project._id }));
    await broker.publishMessage(Buffer.from(JSON.stringify(event)), { headers }, "", `${broker.settings.queue}.dlq`);
    await until(async () => archive.tasks.size === 0 && (await broker.getChannel().checkQueue(`${broker.settings.queue}.dlq`)).messageCount === 0);
    assert.equal(await DeadLetter.countDocuments({ clientId: user.clientId }), 1);
    assert.equal((await dlq.detail(user, String(project._id), archived._id)).replayable, true);
    assert.equal((await dlq.detail(user, String(project._id), archived._id)).payload, undefined);
    await dlq.discard(user, String(project._id), archived._id);
    assert.equal((await DeadLetter.findById(archived._id)).status, "discarded");
    assert.equal((await dlq.replay(user, String(project._id), archived._id)).status, "replayed");
    const replayed = await broker.getChannel().get(broker.settings.queue, { noAck: false });
    assert.equal(JSON.parse(replayed.content.toString()).eventId, event.eventId);
    assert.equal(replayed.properties.headers?.["x-retry-count"], undefined);
    broker.getChannel().ack(replayed);
    await assert.rejects(dlq.replay(user, String(project._id), archived._id), { statusCode: 409 });

    await broker.publishMessage(Buffer.from("invalid JSON"), {}, "", `${broker.settings.queue}.dlq`);
    await until(() => DeadLetter.exists({ clientId: null, projectId: null }));
    assert.equal((await dlq.list(user, String(project._id), { status: "pending" })).total, 0);
    server = createApp({ authService: auth, alertService: alerts, deadLetterService: dlq }).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const request = async (path, token = first.token) => fetch(`http://127.0.0.1:${server.address().port}/api/projects/${project._id}/${path}`, { headers: { authorization: `Bearer ${token}` } });
    for (const path of ["alerts", "incidents", "dead-letters", `dead-letters/${archived._id}`]) assert.equal((await request(path, other.token)).status, 404);
    const response = await request("incidents");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).pagination.total, 1);
    await User.updateOne({ _id: user._id }, { role: "client_viewer" });
    assert.equal((await request("alerts")).status, 200);
    assert.equal((await request("dead-letters")).status, 403);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (archive) await archive.stop();
    if (broker.getChannel()) {
      await broker.getChannel().deleteQueue(`${broker.settings.queue}.retry.1`);
      await broker.getChannel().deleteQueue(`${broker.settings.queue}.dlq`);
      await broker.getChannel().deleteQueue(broker.settings.queue);
      await broker.getChannel().deleteExchange(broker.settings.exchange);
    }
    await broker.close();
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end();
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
