// JSON contracts returned by the monitoring API. Dates and IDs arrive as strings.
export interface User {
  id: string; username: string; email: string; clientId: string | null;
  role: "super_admin" | "client_admin" | "client_viewer";
  permissions?: { canCreateApiKeys: boolean; canManageUsers: boolean; canViewAnalytics: boolean; canExportData: boolean } | null;
}
export interface Session { user: User; organization: { id: string; name: string; slug: string } | null; }
export interface Project {
  id: string; clientId: string; name: string; slug: string; description: string; isActive: boolean; createdAt: string;
}
export type Environment = "production" | "staging" | "development" | "testing";
export interface ApiKey {
  keyId: string; projectId: string; name: string; keyPrefix: string; environment: Environment;
  isActive: boolean; expiresAt: string; createdAt: string;
}
export type IssuedKey = ApiKey & { apiKey: string };
export interface Metric {
  bucketStart?: string; endpoint?: string; method?: string; updatedAt?: string;
  requestCount: number; successCount: number; errorCount: number; retainedCount: number;
  successRate: number; errorRate: number; averageLatencyMs: number; minLatencyMs: number; maxLatencyMs: number;
  p50Ms: number; p95Ms: number; p99Ms: number; sampled: boolean;
}
export type NumericMetric = { [K in keyof Metric]: Metric[K] extends number ? K : never }[keyof Metric] & string;
export interface ChartSeries { key: NumericMetric; label: string; color: string; }
export interface ApiResponse<T> { success: boolean; data: T; message?: string; }
export interface Paginated<T> extends ApiResponse<T[]> { pagination: { page: number; limit: number; total: number; totalPages: number }; }
export interface AnalyticsData {
  overview: { overview: Metric };
  metrics: { metrics: Metric[] };
  endpoints: { endpoints: Metric[] };
  errors: { errors: { endpoint: string; method: string; statusCode: number; errorCount: number }[] };
}
export type View = "overview" | "traffic" | "latency" | "errors" | "endpoints" | "events" | "alerts" | "deadletters" | "settings";
export interface AlertRule {
  _id: string; name: string; metric: "error_rate" | "average_latency" | "p95_latency" | "request_count";
  operator: "gt" | "lt"; threshold: number; durationMinutes: number; enabled: boolean; endpoint?: string | null;
}
export interface AlertIncident {
  _id: string; name: string; status: "open" | "resolved"; observedValue: number; firedAt: string; resolvedAt?: string | null;
}
export interface RawEvent {
  eventId: string; timestamp: string; method: string; endpoint: string; statusCode: number; latencyMs: number; serviceName: string;
  [field: string]: unknown;
}
export interface DeadLetter {
  _id: string; eventId?: string; failureReason: string; retryCount: number; failedAt: string;
  status: "pending" | "replaying" | "replayed" | "discarded";
}
export interface DeadLetterDetail extends DeadLetter { replayable: boolean; event: Record<string, unknown> | null; validationErrors: { field?: string; message: string }[]; }
export interface DeadLetterAction { id: string; kind: "replay" | "discard"; }
export type FormValues = Record<string, string>;
export type AlertFormValues = Record<string, string | number>;
export type AlertMessage = Error | string | null | undefined;
