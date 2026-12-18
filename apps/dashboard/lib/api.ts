export async function request<T>(path: string, { method = "GET", body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(`/api/backend${path}`, {
    method, credentials: "same-origin", cache: "no-store", signal,
    headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json() as { error?: unknown; message?: string };
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event("session-expired"));
    const details = Array.isArray(result.error) ? result.error.filter((item: unknown) => typeof item === "string").join(". ") : "";
    throw Object.assign(new Error(details || result.message || "Request failed"), { status: response.status });
  }
  return result as T;
}

export const number = (value?: number | null) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value || 0);
export const milliseconds = (value?: number | null) => `${number(value)} ms`;
export const dateTime = (value?: string | Date | null) => value ? new Date(value).toLocaleString() : "—";

export function formValues(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value)]));
}

export const toError = (error: unknown): Error => error instanceof Error ? error : new Error("Request failed");
