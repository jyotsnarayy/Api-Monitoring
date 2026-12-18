import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import postgres from "../src/shared/config/postgres.js";
import errorHandler from "../src/shared/middleware/errorHandler.js";
import AppError from "../src/shared/utils/AppError.js";

const dependencies = {
  redis: { getClient: () => ({ ping: async () => "PONG" }) },
  postgres: { query: async () => ({ rows: [] }) },
  mongodb: { getConnection: () => ({ readyState: 1, db: { admin: () => ({ ping: async () => {} }) } }) },
  rabbitmq: { getStatus: () => "connected", getChannel: () => ({ checkQueue: async () => {} }) },
};

async function withServer(deps, run) {
  const server = createApp(deps).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test("PostgreSQL reuses its pool", async () => {
  assert.equal(postgres.getPool(), postgres.getPool());
  await postgres.close();
});

test("health endpoints distinguish liveness and readiness", async () => {
  await withServer(dependencies, async base => {
    assert.equal((await fetch(`${base}/health/live`)).status, 200);
    const response = await fetch(`${base}/health/ready`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.services.rabbitmq, "ready");
  });
  await withServer({ ...dependencies, postgres: { query: async () => { throw Error("offline"); } } }, async base => {
    assert.equal((await fetch(`${base}/health/live`)).status, 200);
    const response = await fetch(`${base}/health/ready`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).data.services.postgres, "unavailable");
  });
});

test("error handler preserves application status and hides internal errors", () => {
  for (const [error, status, message] of [
    [new AppError("Invalid request", 400), 400, "Invalid request"],
    [new Error("secret database details"), 500, "Internal Server Error"],
  ]) {
    const response = { status(value) { assert.equal(value, status); return this; }, json(body) { assert.equal(body.message, message); } };
    errorHandler(error, { path: "/test", method: "GET" }, response, () => {});
  }
});

test("malformed JSON passes through the final error handler", async () => {
  await withServer(dependencies, async base => {
    const response = await fetch(`${base}/anything`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).success, false);
  });
});
