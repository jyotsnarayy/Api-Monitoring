import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { ProjectService } from "../src/services/projects/ProjectService.js";
import projects from "../src/services/projects/repository/ProjectRepository.js";
import apiKeys from "../src/services/projects/repository/ApiKeyRepository.js";

const user = { _id: new mongoose.Types.ObjectId(), clientId: new mongoose.Types.ObjectId(), role: "client_admin", permissions: { canCreateApiKeys: true } };
const projectId = new mongoose.Types.ObjectId().toString();

test("repositories reject missing tenant scope before querying", async () => {
  await assert.rejects(projects.findById(null, projectId), { statusCode: 403 });
  await assert.rejects(projects.findAll(null, 1, 20), { statusCode: 403 });
  await assert.rejects(apiKeys.revoke(null, projectId, "key"), { statusCode: 403 });
});

test("project input is validated and client ownership comes from the user", async () => {
  let saved;
  const service = new ProjectService({ create: async (clientId, userId, body) => {
    saved = { clientId, userId, body };
    return { _id: projectId, clientId, ...body };
  } });
  await service.create(user, { name: "Backend", slug: "Backend", clientId: "forged", createdBy: "forged", isActive: false });
  assert.equal(saved.clientId, user.clientId);
  assert.equal(saved.userId, user._id);
  assert.deepEqual(saved.body, { name: "Backend", slug: "backend", description: "" });
  for (const body of [null, {}, { name: "A", slug: "backend" }, { name: "Backend", slug: {} }]) {
    await assert.rejects(service.create(user, body), { statusCode: 400 });
  }
  await assert.rejects(service.create({ ...user, role: "client_viewer" }, { name: "Backend", slug: "backend" }), { statusCode: 403 });
});

test("project listing uses bounded pagination", async () => {
  const service = new ProjectService({ findAll: async (clientId, page, limit) => {
    assert.equal(clientId, user.clientId);
    assert.equal(page, 2);
    assert.equal(limit, 5);
    return { projects: [], total: 0 };
  } });
  await service.list(user, { page: "2", limit: "5" });
  for (const query of [{ page: "0" }, { limit: "101" }, { page: ["1", "2"] }, { limit: "abc" }]) {
    await assert.rejects(service.list(user, query), { statusCode: 400 });
  }
});

test("API key creation stores a hash, not the returned secret", async () => {
  const stored = [];
  const service = new ProjectService({ findById: async () => ({ _id: projectId }) }, {
    create: async (clientId, id, userId, key) => {
      stored.push(key);
      assert.equal(clientId, user.clientId);
      assert.equal(id, projectId);
      assert.equal(userId, user._id);
      return { ...key, projectId: id, isActive: true };
    },
  });
  const first = await service.createApiKey(user, projectId, { name: "Production", keyValue: "forged", permissions: { canReadAnalytics: true } });
  const second = await service.createApiKey(user, projectId, { name: "Production" });
  assert.notEqual(first.apiKey, second.apiKey);
  assert.match(first.apiKey, /^am_[0-9a-f-]{36}\.[0-9a-f]{64}$/);
  assert.equal(stored[0].keyHash, createHash("sha256").update(first.apiKey).digest("hex"));
  assert.equal(stored[0].apiKey, undefined);
  assert.equal(stored[0].keyValue, undefined);
  assert.equal(stored[0].permissions, undefined);
  assert.equal(first.keyHash, undefined);
  assert.equal(first.environment, "production");
});

test("key permissions, expiration, and project ownership are checked before creation", async () => {
  const service = new ProjectService({ findById: async () => null }, { create: async () => assert.fail("must not persist") });
  for (const body of [null, {}, { name: "key", environment: "invalid" }, { name: "key", expiresAt: "2000-01-01" }, { name: "key", expiresAt: {} }]) {
    await assert.rejects(service.createApiKey(user, projectId, body), { statusCode: 400 });
  }
  await assert.rejects(service.createApiKey(user, projectId, { name: "key" }), { statusCode: 404 });
  await assert.rejects(service.createApiKey(user, "invalid", { name: "key" }), { statusCode: 400 });
  await assert.rejects(service.createApiKey({ ...user, permissions: {} }, projectId, { name: "key" }), { statusCode: 403 });
});
