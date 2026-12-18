import type { AnalyticsFilters, AggregateKind, MetricRow, Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import postgres from "../../../shared/config/postgres.js";
import ApiHit from "../../../shared/models/ApiHits.js";
import AppError from "../../../shared/utils/AppError.js";

class AnalyticsRepository {
  database: Pick<typeof postgres, "query">;

  constructor(database = postgres) { this.database = database; }

  scope(tenantId: Id, projectId: string) {
    if (!mongoose.isObjectIdOrHexString(tenantId) || !mongoose.isObjectIdOrHexString(projectId)) {
      throw new AppError("Organization and project scope are required", 403);
    }
    return { clientId: tenantId, projectId };
  }

  sqlFilter(tenantId: Id, projectId: string, filters: AnalyticsFilters) {
    this.scope(tenantId, projectId);
    const values: unknown[] = [tenantId, projectId, filters.from, filters.to];
    const clauses = ["tenant_id=$1", "project_id=$2", "bucket_start >= $3", "bucket_start < $4"];
    for (const [field, column] of [["environment", "environment"], ["serviceName", "service_name"], ["endpoint", "endpoint"], ["method", "method"]]) {
      if (filters[field as keyof AnalyticsFilters] !== undefined) { values.push(filters[field as keyof AnalyticsFilters]); clauses.push(`${column}=$${values.length}`); }
    }
    return { where: clauses.join(" AND "), values };
  }

  async aggregate(tenantId: Id, projectId: string, filters: AnalyticsFilters, kind: AggregateKind) {
    const dimensions = { overview: [], metrics: ["bucket_start"], endpoints: ["endpoint", "method"] }[kind];
    if (!dimensions) throw new Error("Invalid analytics query");
    const { where, values } = this.sqlFilter(tenantId, projectId, filters);
    const cols = dimensions.join(", ");
    const prefix = cols ? `${cols}, ` : "";
    const group = cols ? `GROUP BY ${cols}` : "";
    const partition = cols ? `PARTITION BY ${cols}` : "";
    const join = cols ? `USING (${cols})` : "ON true";
    const order = kind === "metrics" ? "ORDER BY bucket_start" : kind === "endpoints" ? "ORDER BY request_count DESC, endpoint, method LIMIT 100" : "";
    const { rows } = await this.database.query<MetricRow>(`
      WITH selected AS (SELECT * FROM api_metrics_1m WHERE ${where}),
      totals AS (
        SELECT ${prefix} COALESCE(SUM(request_count),0) AS request_count,
          COALESCE(SUM(success_count),0) AS success_count, COALESCE(SUM(error_count),0) AS error_count,
          COALESCE(SUM(retained_count),0) AS retained_count, COALESCE(SUM(latency_sum),0) AS latency_sum,
          MIN(latency_min) AS latency_min, MAX(latency_max) AS latency_max, MAX(updated_at) AS updated_at
        FROM selected ${group}
      ), histogram AS (
        SELECT ${prefix} h.key::double precision AS latency, SUM(h.value::double precision) AS weight
        FROM selected CROSS JOIN LATERAL jsonb_each_text(latency_histogram) h GROUP BY ${prefix} h.key
      ), ranked AS (
        SELECT *, SUM(weight) OVER (${partition} ORDER BY latency) AS cumulative,
          SUM(weight) OVER (${partition}) AS total FROM histogram
      ), quantiles AS (
        SELECT ${prefix} MIN(latency) FILTER (WHERE cumulative >= total * 0.50) AS p50,
          MIN(latency) FILTER (WHERE cumulative >= total * 0.95) AS p95,
          MIN(latency) FILTER (WHERE cumulative >= total * 0.99) AS p99 FROM ranked ${group}
      )
      SELECT totals.*, LEAST(quantiles.p50, totals.latency_max) AS p50,
        LEAST(quantiles.p95, totals.latency_max) AS p95, LEAST(quantiles.p99, totals.latency_max) AS p99
      FROM totals LEFT JOIN quantiles ${join} ${order}
    `, values);
    return rows;
  }

  async errors(tenantId: Id, projectId: string, filters: AnalyticsFilters) {
    const { where, values } = this.sqlFilter(tenantId, projectId, filters);
    const { rows } = await this.database.query(`SELECT endpoint, method, status.key::integer AS status_code,
      SUM(status.value::double precision) AS error_count FROM api_metrics_1m
      CROSS JOIN LATERAL jsonb_each_text(status_counts) status
      WHERE ${where} AND status.key::integer >= 400
      GROUP BY endpoint, method, status.key ORDER BY error_count DESC, endpoint, method, status_code LIMIT 100`, values);
    return rows;
  }

  async events(tenantId: Id, projectId: string, filters: AnalyticsFilters) {
    const query: Record<string, unknown> = { ...this.scope(tenantId, projectId), timestamp: { $gte: new Date(filters.from), $lt: new Date(filters.to) } };
    for (const field of ["environment", "serviceName", "endpoint", "method", "statusCode", "traceId"]) {
      if (filters[field as keyof AnalyticsFilters] !== undefined) query[field] = filters[field as keyof AnalyticsFilters];
    }
    const [events, total] = await Promise.all([
      ApiHit.find(query).select("-__v -aggregatedAt").sort({ timestamp: -1, _id: -1 })
        .skip(((filters.page || 1) - 1) * (filters.limit || 20)).limit(filters.limit || 20).maxTimeMS(5000).lean(),
      ApiHit.countDocuments(query).maxTimeMS(5000),
    ]);
    return { events, total };
  }

  async event(tenantId: Id, projectId: string, eventId: string) {
    return ApiHit.findOne({ ...this.scope(tenantId, projectId), eventId }).select("-__v -aggregatedAt").maxTimeMS(5000).lean();
  }
}

export { AnalyticsRepository };
export default new AnalyticsRepository();
