import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { AuthService } from "../src/services/auth/AuthService.js";
import repository from "../src/services/auth/routes/userRepository.js";
import User from "../src/shared/models/User.js";
import Client from "../src/shared/models/Client.js";

const uri = process.env.MONGO_TEST_URI;

test("MongoDB registration is atomic, passwords are hashed, and tenants remain isolated", { skip: !uri }, async () => {
  await mongoose.connect(uri, { dbName: `auth_test_${Date.now()}`, serverSelectionTimeoutMS: 10000 });
  try {
    await Promise.all([User.init(), Client.init()]);
    const service = new AuthService(repository, { secret: "integration-test-secret", expiresIn: "1h" });
    const body = { username: "admin", email: "admin@example.com", password: "StrongPass123!", organizationName: "Example", organizationSlug: "example" };
    const result = await service.register(body);
    const stored = await User.findById(result.user.id).select("+password");
    assert.notEqual(stored.password, body.password);
    assert.ok(await bcrypt.compare(body.password, stored.password));
    assert.equal((await User.findById(result.user.id)).password, undefined);
    assert.equal(result.user.password, undefined);
    assert.equal(String((await Client.findById(result.organization.id)).createdBy), result.user.id);
    assert.ok((await service.login(body)).token);
    assert.equal(String((await service.authenticate(`Bearer ${result.token}`)).client._id), result.organization.id);

    await assert.rejects(service.register({ ...body, organizationSlug: "rollback-check" }), { code: 11000 });
    assert.equal(await Client.countDocuments({ slug: "rollback-check" }), 0);
    await assert.rejects(service.register({ ...body, username: "second", email: "second@example.com" }), { code: 11000 });
    assert.equal(await User.countDocuments({ email: "second@example.com" }), 0);

    const second = await service.register({ ...body, username: "second", email: "second@example.com", organizationSlug: "second" });
    const scoped = await repository.findAll(result.organization.id);
    assert.equal(scoped.length, 1);
    assert.equal(String(scoped[0]._id), result.user.id);
    assert.notEqual(result.organization.id, second.organization.id);
    await assert.rejects(repository.findAll(), /Client scope/);
    await Client.updateOne({ _id: result.organization.id }, { isActive: false });
    await assert.rejects(service.authenticate(`Bearer ${result.token}`), { statusCode: 403 });
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
