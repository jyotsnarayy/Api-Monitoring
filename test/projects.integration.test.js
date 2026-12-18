import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { ProjectService } from "../src/services/projects/ProjectService.js";
import { AuthService } from "../src/services/auth/AuthService.js";
import userRepository from "../src/services/auth/routes/userRepository.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";
import Project from "../src/shared/models/Project.js";
import ApiKey from "../src/shared/models/ApiKey.js";

const uri = process.env.MONGO_TEST_URI;

test("project/key APIs enforce ownership, permissions, hashing and revocation in MongoDB", { skip: !uri }, async () => {
  await mongoose.connect(uri, { dbName: `projects_test_${Date.now()}`, serverSelectionTimeoutMS: 10000 });
  let server;
  try {
    await Promise.all([User.init(), Client.init(), Project.init(), ApiKey.init()]);
    const auth = new AuthService(userRepository, { secret: "project-integration-secret", expiresIn: "1h" });
    const body = { username: "admin", email: "admin@example.com", password: "StrongPass123!", organizationName: "Example", organizationSlug: "example" };
    const first = await auth.register(body);
    const second = await auth.register({ ...body, username: "other", email: "other@example.com", organizationSlug: "other" });
    server = createApp({ authService: auth, projectService: new ProjectService(undefined, undefined, { revoke: async () => {} }) }).listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/projects`;
    const request = async (path, token, method = "GET", body) => {
      const response = await fetch(base + path, {
        method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    };

    assert.equal((await request("", null)).status, 401);
    const created = await request("", first.token, "POST", { name: "Backend", slug: "backend", clientId: second.organization.id });
    assert.equal(created.status, 201);
    const projectId = created.body.data.id;
    assert.equal(created.body.data.clientId, first.organization.id);
    assert.equal((await request("", first.token, "POST", { name: "Duplicate", slug: "backend" })).status, 409);
    assert.equal((await request("", second.token, "POST", { name: "Other Backend", slug: "backend" })).status, 201);
    const listed = await request("?page=1&limit=10", first.token);
    assert.equal(listed.body.pagination.total, 1);
    assert.equal(listed.body.data[0].id, projectId);
    assert.equal((await request("?limit=101", first.token)).status, 400);
    assert.equal((await request(`/${projectId}/api-keys`, second.token, "POST", { name: "stolen" })).status, 404);

    const issued = await request(`/${projectId}/api-keys`, first.token, "POST", { name: "Production", keyValue: "forged", projectId: "forged" });
    assert.equal(issued.status, 201);
    const key = issued.body.data;
    assert.equal(key.keyHash, undefined);
    const stored = await ApiKey.findOne({ clientId: first.organization.id, projectId, keyId: key.keyId }).select("+keyHash");
    assert.equal(stored.keyHash, createHash("sha256").update(key.apiKey).digest("hex"));
    assert.equal(stored.keyValue, undefined);
    assert.equal(stored.permissions.canReadAnalytics, false);
    assert.equal(stored.toJSON().keyHash, undefined);
    const raw = await ApiKey.collection.findOne({ keyId: key.keyId });
    assert.equal(raw.keyValue, undefined);
    assert.ok(!JSON.stringify(raw).includes(key.apiKey));
    assert.equal((await ApiKey.findOne({ keyId: key.keyId })).keyHash, undefined);

    const listedKeys = await request(`/${projectId}/api-keys`, first.token);
    assert.equal(listedKeys.status, 200);
    assert.equal(listedKeys.body.pagination.total, 1);
    assert.equal(listedKeys.body.data[0].keyId, key.keyId);
    assert.equal(listedKeys.body.data[0].keyHash, undefined);
    assert.equal(listedKeys.body.data[0].apiKey, undefined);
    assert.equal((await request(`/${projectId}/api-keys`, second.token)).status, 404);
    assert.equal((await request(`/${projectId}/api-keys?limit=101`, first.token)).status, 400);
    const otherProject = (await request("", second.token)).body.data[0].id;
    assert.equal((await request(`/${otherProject}/api-keys/${key.keyId}`, second.token, "DELETE")).status, 404);
    assert.equal((await request(`/${projectId}/api-keys/${key.keyId}`, second.token, "DELETE")).status, 404);
    assert.equal((await ApiKey.findOne({ keyId: key.keyId })).isActive, true);
    const revoked = await request(`/${projectId}/api-keys/${key.keyId}`, first.token, "DELETE");
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.isActive, false);
    assert.equal(revoked.body.data.apiKey, undefined);
    assert.equal(revoked.body.data.keyHash, undefined);
    assert.equal((await request(`/${projectId}/api-keys/${key.keyId}`, first.token, "DELETE")).status, 200);
    assert.equal((await ApiKey.findOne({ keyId: key.keyId })).isActive, false);

    await User.updateOne({ _id: first.user.id }, { role: "client_viewer" });
    assert.equal((await request("", first.token)).status, 200);
    assert.equal((await request(`/${projectId}/api-keys`, first.token)).status, 403);
    assert.equal((await request("", first.token, "POST", { name: "Denied", slug: "denied" })).status, 403);
    assert.equal((await request(`/${projectId}/api-keys`, first.token, "POST", { name: "Denied" })).status, 403);
    assert.equal((await request(`/${projectId}/api-keys/${key.keyId}`, first.token, "DELETE")).status, 403);
    await User.updateOne({ _id: first.user.id }, { role: "client_admin", "permissions.canCreateApiKeys": false });
    assert.equal((await request(`/${projectId}/api-keys`, first.token, "POST", { name: "Denied" })).status, 403);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
