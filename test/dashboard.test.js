import test from "node:test";
import assert from "node:assert/strict";
import { proxyRequest } from "../apps/dashboard/lib/proxy.js";

function request(path, method = "GET", origin = "http://localhost:3001") {
  return new Request(`http://localhost:3001/api/backend/${path}`, {
    method, headers: { origin, "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify({ email: "test@example.com", password: "test" }) } : {}),
  });
}

test("dashboard proxy hides login JWT from browser response", async () => {
  const result = await proxyRequest(request("auth/login", "POST"), ["auth", "login"], undefined, {
    fetch: async () => Response.json({ success: true, data: { token: "secret-jwt", user: { id: "user" } } }),
  });
  assert.equal(result.sessionToken, "secret-jwt");
  assert.equal(result.body.data.token, undefined);
  assert.equal(result.body.data.user.id, "user");
});

test("dashboard proxy rejects cross-origin writes and unapproved destinations", async () => {
  const never = { fetch: async () => assert.fail("must not contact backend") };
  assert.equal((await proxyRequest(request("projects", "POST", "https://other.example"), ["projects"], "token", never)).status, 403);
  assert.equal((await proxyRequest(request("auth/login", "POST", "https://other.example"), ["auth", "login"], undefined, never)).status, 403);
  assert.equal((await proxyRequest(request("health"), ["health"], "token", never)).status, 404);
  assert.equal((await proxyRequest(request("projects"), ["projects"], undefined, never)).status, 401);
});

test("dashboard proxy authenticates approved requests and clears expired sessions", async () => {
  const result = await proxyRequest(request("projects"), ["projects"], "jwt", {
    baseURL: "http://backend:5000",
    fetch: async (url, options) => {
      assert.equal(url.href, "http://backend:5000/api/projects");
      assert.equal(options.headers.authorization, "Bearer jwt");
      assert.equal(options.cache, "no-store");
      return Response.json({ success: false, message: "Token expired" }, { status: 401 });
    },
  });
  assert.equal(result.clearSession, true);
  const logout = await proxyRequest(request("auth/logout", "POST"), ["auth", "logout"], "jwt");
  assert.equal(logout.clearSession, true);
  assert.equal(logout.status, 200);
});

test("dashboard proxy reports backend outages without exposing internal errors", async () => {
  const result = await proxyRequest(request("projects"), ["projects"], "jwt", { fetch: async () => { throw Error("internal secret"); } });
  assert.equal(result.status, 503);
  assert.ok(!JSON.stringify(result.body).includes("internal secret"));
});

test("dashboard origin checks use the browser host behind the standalone server", async () => {
  const incoming = new Request("http://0.0.0.0:3001/api/backend/auth/logout", {
    method: "POST", headers: { host: "localhost:3001", origin: "http://localhost:3001", "x-forwarded-proto": "http" },
  });
  assert.equal((await proxyRequest(incoming, ["auth", "logout"], "jwt")).status, 200);
});

test("dashboard forwards alert updates and protects operational writes", async () => {
  const path = ["projects", "a".repeat(24), "alerts", "b".repeat(24)];
  const incoming = new Request(`http://localhost:3001/api/backend/${path.join("/")}`, {
    method: "PATCH", headers: { origin: "http://localhost:3001" }, body: JSON.stringify({ enabled: false }),
  });
  const result = await proxyRequest(incoming, path, "jwt", { fetch: async (url, options) => {
    assert.equal(options.method, "PATCH");
    assert.deepEqual(JSON.parse(options.body), { enabled: false });
    return Response.json({ success: true });
  } });
  assert.equal(result.status, 200);
  const replay = ["projects", "a".repeat(24), "dead-letters", "c".repeat(64), "replay"];
  assert.equal((await proxyRequest(request(replay.join("/"), "POST", "https://other.example"), replay, "jwt")).status, 403);
});
