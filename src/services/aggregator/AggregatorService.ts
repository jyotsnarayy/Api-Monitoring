import type { AggregateRow, Id } from "../../shared/types.js";
import { metrics } from "../../shared/observability/metrics.js";
import config from "../../shared/config/env.js";
import postgres from "../../shared/config/postgres.js";
import repository from "./repository/AggregationRepository.js";

const insertSQL = `INSERT INTO api_metrics_1m (
  tenant_id, project_id, environment, service_name, endpoint, method, bucket_start,
  request_count, success_count, error_count, retained_count, latency_sum, latency_min, latency_max,
  latency_histogram, status_counts
) SELECT tenant_id, project_id, environment, service_name, endpoint, method, bucket_start,
  request_count, success_count, error_count, retained_count, latency_sum, latency_min, latency_max,
  latency_histogram, status_counts FROM jsonb_to_recordset($1::jsonb) AS row(
    tenant_id varchar, project_id varchar, environment varchar, service_name varchar, endpoint varchar,
    method varchar, bucket_start timestamptz, request_count double precision, success_count double precision,
    error_count double precision, retained_count bigint, latency_sum double precision,
    latency_min double precision, latency_max double precision, latency_histogram jsonb, status_counts jsonb
  )`;

class AggregatorService {
  source: typeof repository;
  pool: import("pg").Pool;
  batchSize: number;

  constructor(source = repository, pool = postgres.getPool(), batchSize = config.aggregator.batchSize) {
    this.source = source;
    this.pool = pool;
    this.batchSize = batchSize;
  }

  async rows(tenantId: Id, projectId: string, start: Date) {
    const groups = new Map<string, AggregateRow>();
    for await (const event of this.source.events(tenantId, projectId, start)) {
      const key = JSON.stringify([event.environment, event.serviceName, event.endpoint, event.method]);
      if (!groups.has(key)) groups.set(key, {
        tenant_id: String(tenantId), project_id: projectId, environment: event.environment, service_name: event.serviceName,
        endpoint: event.endpoint, method: event.method, bucket_start: start.toISOString(),
        request_count: 0, success_count: 0, error_count: 0, retained_count: 0,
        latency_sum: 0, latency_min: event.latencyMs, latency_max: event.latencyMs,
        latency_histogram: {}, status_counts: {},
      });
      const row = groups.get(key)!;
      const weight = 1 / event.sampleRate;
      if (!Number.isFinite(weight)) throw new Error("Invalid sampling weight");
      const bound = event.latencyMs === 0 ? 0 : Number(Math.pow(1.05, Math.ceil(Math.log(event.latencyMs) / Math.log(1.05))).toPrecision(12));
      row.request_count += weight;
      row.success_count += event.statusCode < 400 ? weight : 0;
      row.error_count += event.statusCode >= 400 ? weight : 0;
      row.retained_count++;
      row.latency_sum += weight * event.latencyMs;
      row.latency_min = Math.min(row.latency_min, event.latencyMs);
      row.latency_max = Math.max(row.latency_max, event.latencyMs);
      row.latency_histogram[bound] = (row.latency_histogram[bound] || 0) + weight;
      row.status_counts[event.statusCode] = (row.status_counts[event.statusCode] || 0) + weight;
    }
    return [...groups.values()];
  }

  async runProject(tenantId: Id, projectId: string) {
    const pending = await this.source.pending(tenantId, projectId, this.batchSize);
    const minutes = new Map<number, import("mongoose").Types.ObjectId[]>();
    for (const event of pending) {
      const minute = Math.floor(new Date(event.timestamp).getTime() / 60000) * 60000;
      if (!minutes.has(minute)) minutes.set(minute, []);
      minutes.get(minute)!.push(event._id);
    }
    for (const [minute, ids] of minutes) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked", [`${tenantId}:${projectId}:${minute}`]);
        if (!lock.rows[0].locked) { await client.query("ROLLBACK"); continue; }
        const start = new Date(minute);
        const rows = await this.rows(tenantId, projectId, start);
        await client.query("DELETE FROM api_metrics_1m WHERE tenant_id=$1 AND project_id=$2 AND bucket_start=$3", [tenantId, projectId, start]);
        if (rows.length) await client.query(insertSQL, [JSON.stringify(rows)]);
        await client.query("COMMIT");
        // A crash here repeats a complete replacement, so counts cannot be doubled.
        await this.source.mark(tenantId, projectId, ids);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
  }

  async runOnce() {
    const finish = metrics.aggregationDuration.startTimer();
    try {
      for await (const { tenantId, projectId } of this.source.projects()) await this.runProject(tenantId, projectId);
      metrics.aggregation.inc({ result: "completed" });
    } catch (error) {
      metrics.aggregation.inc({ result: "failed" });
      throw error;
    } finally { finish(); }
  }
}

export default AggregatorService;
