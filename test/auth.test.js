import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { AuthService } from "../src/services/auth/AuthService.js";
import { authorize } from "../src/shared/middleware/auth.js";
import User from "../src/shared/models/User.js";
import { createApp } from "../src/app.js";

const jwtConfig = { secret: "test-secret-for-authentication-only", expiresIn: "1h" };
const registration = { username: "admin", email: "ADMIN@example.com", password: "StrongPass123!", organizationName: "Example", organizationSlug: "example" };

async function fixture() {
  const client = { _id: new mongoose.Types.ObjectId(), name: "Example", slug: "example", isActive: true };
  const user = { _id: new mongoose.Types.ObjectId(), username: "admin", email: "admin@example.com", password: await bcrypt.hash(registration.password, 4), clientId: client._id, role: "client_admin", isActive: true, permissions: {} };
  let saved;
  const repository = {
    createOrganizationAdmin: async data => { saved = data; return { user, client }; },
    findByEmail: async email => email === user.email ? user : null,
    findById: async id => id === String(user._id) ? user : null,
    findClient: async id => String(id) === String(client._id) ? client : null,
  };
  return { service: new AuthService(repository, jwtConfig), user, client, getSaved: () => saved };
}

test("registration ignores caller role and tenant and never returns password", async () => {
  const { service, getSaved } = await fixture();
  const result = await service.register({ ...registration, role: "super_admin", clientId: "other-tenant", permissions: { canManageUsers: false } });
  assert.equal(getSaved().email, "admin@example.com");
  assert.equal(getSaved().role, undefined);
  assert.equal(getSaved().clientId, undefined);
  assert.equal(getSaved().permissions, undefined);
  assert.equal(result.user.password, undefined);
  assert.equal(result.user.role, "client_admin");
  assert.equal(jwt.verify(result.token, jwtConfig.secret).sub, result.user.id);
});

test("invalid registration and oversized passwords are rejected before persistence", async () => {
  const { service, getSaved } = await fixture();
  for (const body of [null, {}, { ...registration, email: {} }, { ...registration, password: "weak" }, { ...registration, password: "Aa1!" + "x".repeat(73) }]) {
    await assert.rejects(service.register(body), { statusCode: 400 });
  }
  assert.equal(getSaved(), undefined);
});

test("login verifies credentials; inactive organizations and users are rejected", async () => {
  const { service, user, client } = await fixture();
  assert.ok((await service.login(registration)).token);
  await assert.rejects(service.login({ ...registration, password: "WrongPass123!" }), { statusCode: 401 });
  await assert.rejects(service.login({ ...registration, email: "missing@example.com" }), { statusCode: 401 });
  client.isActive = false;
  await assert.rejects(service.login(registration), { statusCode: 403 });
  client.isActive = true;
  user.isActive = false;
  await assert.rejects(service.login(registration), { statusCode: 401 });
});

test("JWT authentication rejects invalid tokens and reloads current role and tenant", async () => {
  const { service, user, client } = await fixture();
  const token = service.token(user);
  assert.equal((await service.authenticate(`Bearer ${token}`)).client._id, client._id);
  user.role = "client_viewer";
  assert.equal((await service.authenticate(`Bearer ${token}`)).user.role, "client_viewer");
  for (const header of [undefined, "Bearer wrong", `Bearer ${jwt.sign({}, "another-secret")}`, `Bearer ${jwt.sign({}, jwtConfig.secret, { subject: String(user._id), expiresIn: -1, issuer: "api-monitoring", audience: "api-monitoring-dashboard" })}`]) {
    await assert.rejects(service.authenticate(header));
  }
  client.isActive = false;
  await assert.rejects(service.authenticate(`Bearer ${token}`), { statusCode: 403 });
  client.isActive = true;
  user.isActive = false;
  await assert.rejects(service.authenticate(`Bearer ${token}`), { statusCode: 401 });
});

test("role middleware denies viewers access to admin routes", () => {
  const guard = authorize("client_admin");
  guard({}, {}, error => assert.equal(error.statusCode, 401));
  guard({ user: { role: "client_viewer" } }, {}, error => assert.equal(error.statusCode, 403));
  guard({ user: { role: "client_admin" } }, {}, error => assert.equal(error, undefined));
});

test("user serialization removes password even after creation", () => {
  const user = new User({ password: "hash", username: "admin" });
  assert.equal(user.toJSON().password, undefined);
  assert.equal(User.schema.path("password").options.select, false);
});

test("auth HTTP routes return formatted responses and protect /me", async () => {
  const { service } = await fixture();
  const server = createApp({ authService: service }).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  try {
    const response = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.equal(response.status, 201);
    const { data } = await response.json();
    const me = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${data.token}` } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).data.organization.slug, "example");
    assert.equal((await fetch(`${base}/me`)).status, 401);
    const login = await fetch(`${base}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) });
    assert.equal(login.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
