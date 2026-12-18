import type { MetricRow, AggregateKind, Input, UserRecord } from "../../shared/types.js";
import { z } from "zod";
import repository from "./repository/AnalyticsRepository.js";
import projects from "../projects/repository/ProjectRepository.js";
import AppError from "../../shared/utils/AppError.js";

const querySchema = z.object({
  projectId: z.string().regex(/^[0-9a-f]{24}$/i),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  environment: z.enum(["production", "staging", "development", "testing"]).optional(),
  serviceName: z.string().min(1).max(256).optional(),
  endpoint: z.string().min(1).max(500).optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]).optional(),
  statusCode: z.string().regex(/^[1-5]\d{2}$/).transform(Number).optional(),
  traceId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  page: z.string().regex(/^\d+$/).transform(Number).refine(value => value >= 1 && value <= 1000).default(1),
  limit: z.string().regex(/^\d+$/).transform(Number).refine(value => value >= 1 && value <= 100).default(20),
});

class AnalyticsService {
  data: typeof repository;
  projects: typeof projects;

  constructor(data = repository, projectRepository = projects) {
    this.data = data;
    this.projects = projectRepository;
  }

  async scope(user: UserRecord, query: Input, raw = false) {
    if (!user?.clientId || !["client_admin", "client_viewer"].includes(user.role) || !user.permissions?.canViewAnalytics) {
      throw new AppError("Analytics access denied", 403);
    }
    const parsed = querySchema.safeParse(query);
    if (!parsed.success) throw new AppError("Invalid analytics filters", 400);
    const filters = parsed.data;
    const to = filters.to ? Date.parse(filters.to) : Date.now();
    const from = filters.from ? Date.parse(filters.from) : to - 86400000;
    if (from >= to || to - from > (raw ? 30 : 7) * 86400000) {
      throw new AppError(`Time range must be positive and no longer than ${raw ? 30 : 7} days`, 400);
    }
    if (!raw && (filters.statusCode !== undefined || filters.traceId !== undefined)) {
      throw new AppError("statusCode and traceId filters are available on event search", 400);
    }
    filters.from = new Date(raw ? from : Math.floor(from / 60000) * 60000).toISOString();
    filters.to = new Date(raw ? to : Math.ceil(to / 60000) * 60000).toISOString();
    if (!await this.projects.findById(user.clientId, filters.projectId)) throw new AppError("Project not found", 404);
    return { tenantId: String(user.clientId), projectId: filters.projectId, filters: { ...filters, from: filters.from!, to: filters.to! } };
  }

  metric(row: MetricRow) {
    const count = Number(row.request_count);
    return {
      ...(row.bucket_start ? { bucketStart: row.bucket_start } : {}),
      ...(row.endpoint ? { endpoint: row.endpoint, method: row.method } : {}),
      requestCount: count, successCount: Number(row.success_count), errorCount: Number(row.error_count),
      retainedCount: Number(row.retained_count),
      successRate: count ? Number(row.success_count) / count * 100 : 0,
      errorRate: count ? Number(row.error_count) / count * 100 : 0,
      averageLatencyMs: count ? Number(row.latency_sum) / count : 0,
      minLatencyMs: Number(row.latency_min || 0), maxLatencyMs: Number(row.latency_max || 0),
      p50Ms: Number(row.p50 || 0), p95Ms: Number(row.p95 || 0), p99Ms: Number(row.p99 || 0),
      sampled: count > Number(row.retained_count), updatedAt: row.updated_at,
    };
  }

  async aggregate(user: UserRecord, query: Input, kind: AggregateKind) {
    const { tenantId, projectId, filters } = await this.scope(user, query);
    const rows = await this.data.aggregate(tenantId, projectId, filters, kind);
    const window = { from: filters.from, to: filters.to, percentilesApproximate: true, percentileBucketPrecision: 0.05 };
    return { ...window, [kind]: kind === "overview" ? this.metric(rows[0]) : rows.map(row => this.metric(row)) };
  }

  async errors(user: UserRecord, query: Input) {
    const { tenantId, projectId, filters } = await this.scope(user, query);
    const rows = await this.data.errors(tenantId, projectId, filters);
    return { from: filters.from, to: filters.to, errors: rows.map(row => ({
      endpoint: row.endpoint, method: row.method, statusCode: row.status_code, errorCount: Number(row.error_count),
    })) };
  }

  async events(user: UserRecord, query: Input) {
    const { tenantId, projectId, filters } = await this.scope(user, query, true);
    const result = await this.data.events(tenantId, projectId, filters);
    return { ...result, page: filters.page, limit: filters.limit };
  }

  async event(user: UserRecord, query: Input, eventId: string) {
    if (typeof eventId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(eventId)) throw new AppError("Invalid event ID", 400);
    const { tenantId, projectId } = await this.scope(user, query, true);
    const event = await this.data.event(tenantId, projectId, eventId);
    if (!event) throw new AppError("Event not found", 404);
    return event;
  }
}

export { AnalyticsService };
export default new AnalyticsService();
