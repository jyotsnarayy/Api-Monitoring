import type { RuleRecord, MetricRow, Input, UserRecord } from "../../shared/types.js";
import { z } from "zod";
import projects from "../projects/repository/ProjectRepository.js";
import repository from "./repository/AlertRepository.js";
import analytics from "../analytics/repository/AnalyticsRepository.js";
import AppError from "../../shared/utils/AppError.js";
import { metrics } from "../../shared/observability/metrics.js";

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  metric: z.enum(["error_rate", "average_latency", "p95_latency", "request_count"]),
  operator: z.enum(["gt", "lt"]), threshold: z.number().finite().min(0).max(1e9),
  durationMinutes: z.number().int().min(1).max(30).default(5),
  minRequests: z.number().int().min(1).max(1000000).default(10),
  environment: z.enum(["production", "staging", "development", "testing"]).optional(),
  endpoint: z.string().min(1).max(500).optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]).optional(),
}).refine(rule => rule.metric !== "error_rate" || rule.threshold <= 100, "Error-rate threshold must be at most 100");

export function pagination(query: Input = {}) {
  const page = query.page === undefined ? 1 : Number(query.page), limit = query.limit === undefined ? 20 : Number(query.limit);
  if ((query.page !== undefined && typeof query.page !== "string") || (query.limit !== undefined && typeof query.limit !== "string") ||
      !Number.isInteger(page) || page < 1 || page > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new AppError("Invalid pagination", 400);
  return { page, limit };
}

class AlertService {
  data: typeof repository;
  projects: typeof projects;
  analytics: typeof analytics;

  constructor(data = repository, projectRepository = projects, metricRepository = analytics) { this.data = data; this.projects = projectRepository; this.analytics = metricRepository; }
  async scope(user: UserRecord, projectId: string, admin = false) {
    if (!user?.clientId || !["client_admin", "client_viewer"].includes(user.role) || (admin ? user.role !== "client_admin" : !user.permissions?.canViewAnalytics)) throw new AppError("Access denied", 403);
    if (!/^[a-f0-9]{24}$/i.test(projectId)) throw new AppError("Invalid project ID", 400);
    if (!await this.projects.findById(user.clientId, projectId)) throw new AppError("Project not found", 404);
    return String(user.clientId);
  }
  async create(user: UserRecord, projectId: string, body: Input) {
    const clientId = await this.scope(user, projectId, true);
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError("Invalid alert rule", 400);
    const rule = await this.data.create(clientId, projectId, user._id, parsed.data);
    return { id: String(rule._id), name: rule.name, metric: rule.metric, operator: rule.operator, threshold: rule.threshold, durationMinutes: rule.durationMinutes, enabled: rule.enabled };
  }
  async list(user: UserRecord, projectId: string, query: Input, incidents = false) {
    const clientId = await this.scope(user, projectId);
    const { page, limit } = pagination(query);
    return { ...await this.data.list(clientId, projectId, page, limit, incidents), page, limit };
  }
  async enabled(user: UserRecord, projectId: string, ruleId: string, body: Input) {
    const clientId = await this.scope(user, projectId, true);
    if (!/^[a-f0-9]{24}$/i.test(ruleId) || typeof body?.enabled !== "boolean") throw new AppError("Valid rule ID and enabled flag are required", 400);
    const rule = await this.data.enabled(clientId, projectId, ruleId, body.enabled);
    if (!rule) throw new AppError("Alert rule not found", 404);
    return { id: String(rule._id), enabled: rule.enabled };
  }
  condition(rule: Pick<RuleRecord, "durationMinutes" | "metric" | "operator" | "threshold" | "minRequests">, rows: MetricRow[], start: Date) {
    const minutes = new Map(rows.map(row => [new Date(row.bucket_start!).getTime(), row]));
    const values = Array.from({ length: rule.durationMinutes }, (_, index) => {
      const row = minutes.get(start.getTime() + index * 60000);
      const count = Number(row?.request_count || 0);
      if (rule.metric === "request_count") return count;
      if (count < rule.minRequests) return null;
      if (rule.metric === "error_rate") return Number(row!.error_count) / count * 100;
      if (rule.metric === "average_latency") return Number(row!.latency_sum) / count;
      return Number(row!.p95);
    });
    return { condition: values.every(value => value !== null && (rule.operator === "gt" ? value > rule.threshold : value < rule.threshold)), value: values.at(-1) ?? 0 };
  }
  async evaluate(now = new Date()) {
    const end = new Date(Math.floor((now.getTime() - 15000) / 60000) * 60000);
    let failed = false;
    for await (const candidate of this.data.rules()) {
      const rule = await this.data.claim(candidate, end);
      if (!rule) continue;
      try {
        const start = new Date(end.getTime() - rule.durationMinutes * 60000);
        const filters = { from: start.toISOString(), to: end.toISOString(), ...Object.fromEntries((["environment", "endpoint", "method"] as const).filter(key => rule[key]).map(key => [key, rule[key]])) };
        const rows = await this.analytics.aggregate(String(rule.clientId), String(rule.projectId), filters, "metrics");
        const transition = await this.data.complete(rule, this.condition(rule, rows, start), start, end);
        metrics.alertEvaluations.inc({ result: transition });
      } catch {
        failed = true;
        metrics.alertEvaluations.inc({ result: "failed" });
        await this.data.release(rule).catch(() => {});
      }
    }
    if (failed) throw new Error("Alert evaluation failed");
  }
}
export { AlertService };
export default new AlertService();
