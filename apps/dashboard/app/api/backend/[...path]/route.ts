import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { proxyRequest } from "../../../../lib/proxy";

export const dynamic = "force-dynamic";
const cookieName = "api_monitor_session";

async function handler(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const token = (await cookies()).get(cookieName)?.value;
  const result = await proxyRequest(request, path, token);
  const response = NextResponse.json(result.body, { status: result.status, headers: { "cache-control": "no-store" } });
  if (result.retryAfter) response.headers.set("Retry-After", result.retryAfter);
  if (result.sessionToken || result.clearSession) response.cookies.set(cookieName, result.sessionToken || "", {
    httpOnly: true, sameSite: "lax", path: "/",
    secure: process.env.DASHBOARD_SESSION_SECURE === "true" || (process.env.NODE_ENV === "production" && process.env.DASHBOARD_SESSION_SECURE !== "false"),
    maxAge: result.clearSession ? 0 : 86400,
  });
  return response;
}

export { handler as GET, handler as POST, handler as PATCH, handler as DELETE };
