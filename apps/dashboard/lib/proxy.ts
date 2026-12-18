interface ProxyBody { success?: boolean; message?: string; data?: { token?: string; [key: string]: unknown }; [key: string]: unknown; }
interface ProxyResult { status: number; body: ProxyBody; clearSession?: boolean; sessionToken?: string; retryAfter?: string | null; }
const project = "[0-9a-fA-F]{24}";
const failure = "[0-9a-f]{64}";
const key = "[0-9a-fA-F-]{36}";
const allowed: [string, RegExp][] = [
  ["POST", /^auth\/(login|register|logout)$/],
  ["GET", /^auth\/me$/],
  ["GET", /^projects$/], ["POST", /^projects$/],
  ["GET", new RegExp(`^projects/${project}/api-keys$`)],
  ["POST", new RegExp(`^projects/${project}/api-keys$`)],
  ["DELETE", new RegExp(`^projects/${project}/api-keys/${key}$`)],
  ["GET", new RegExp(`^projects/${project}/(alerts|incidents|dead-letters)$`)],
  ["POST", new RegExp(`^projects/${project}/alerts$`)],
  ["PATCH", new RegExp(`^projects/${project}/alerts/${project}$`)],
  ["GET", new RegExp(`^projects/${project}/dead-letters/${failure}$`)],
  ["POST", new RegExp(`^projects/${project}/dead-letters/${failure}/(replay|discard)$`)],
  ["GET", /^analytics\/(overview|metrics|endpoints|errors|events)$/],
  ["GET", /^analytics\/events\/[a-zA-Z0-9_-]{1,128}$/],
];

export async function proxyRequest(request: Request, path: string[], token?: string, options: { baseURL?: string; fetch?: typeof fetch } = {}): Promise<ProxyResult> {
  const route = path.join("/");
  const error = (message: string, status: number): ProxyResult => ({ status, body: { success: false, message }, clearSession: status === 401 });
  if (!allowed.some(([method, pattern]) => method === request.method && pattern.test(route))) return error("Endpoint not found", 404);
  const incoming = new URL(request.url);
  const protocol = request.headers.get("x-forwarded-proto") || incoming.protocol.slice(0, -1);
  const origin = `${protocol}://${request.headers.get("host") || incoming.host}`;
  if (request.method !== "GET" && request.headers.get("origin") !== origin) return error("Invalid request origin", 403);
  if (route === "auth/logout") return { status: 200, body: { success: true }, clearSession: true };
  const publicRoute = route === "auth/login" || route === "auth/register";
  if (!publicRoute && !token) return error("Authentication required", 401);
  const url = new URL(`/api/${route}${new URL(request.url).search}`, options.baseURL || process.env.API_BASE_URL || "http://localhost:3000");
  try {
    const response = await (options.fetch || fetch)(url, {
      method: request.method,
      headers: { "content-type": "application/json", ...(!publicRoute ? { authorization: `Bearer ${token}` } : {}) },
      body: ["POST", "PATCH", "DELETE"].includes(request.method) ? await request.text() : undefined,
      cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    const body = await response.json() as ProxyBody;
    let sessionToken;
    if (publicRoute && response.ok && typeof body.data?.token === "string") {
      sessionToken = body.data.token;
      delete body.data.token;
    }
    return { status: response.status, body, sessionToken, clearSession: !publicRoute && response.status === 401,
      retryAfter: response.headers.get("retry-after") };
  } catch { return error("Cannot reach the monitoring API. Check that the backend is running.", 503); }
}
