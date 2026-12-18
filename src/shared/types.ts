import type { InferSchemaType, HydratedDocument, Types } from "mongoose";
import type User from "./models/User.js";
import type Client from "./models/Client.js";
import type Project from "./models/Project.js";
import type ApiKey from "./models/ApiKey.js";
import type Rule from "./models/AlertRule.js";
import type Incident from "./models/AlertIncident.js";
import type DeadLetter from "./models/DeadLetter.js";
import type { z } from "zod";
import type eventSchema from "../services/ingest/eventSchema.js";
import type envelopeSchema from "../services/processor/eventEnvelopeSchema.js";
export type Id = string | Types.ObjectId;
export type UserRecord = HydratedDocument<InferSchemaType<typeof User.schema>>;
export type ClientRecord = HydratedDocument<InferSchemaType<typeof Client.schema>>;
export type ProjectRecord = HydratedDocument<InferSchemaType<typeof Project.schema>>;
export type KeyRecord = HydratedDocument<InferSchemaType<typeof ApiKey.schema>>;
export type RuleRecord = InferSchemaType<typeof Rule.schema> & { _id: Types.ObjectId };
export type IncidentRecord = InferSchemaType<typeof Incident.schema> & { _id: Types.ObjectId };
export type DeadLetterRecord = InferSchemaType<typeof DeadLetter.schema> & { _id: string };
export type EventInput = z.infer<typeof eventSchema>;
export type EventEnvelope = z.infer<typeof envelopeSchema>;
export type Input = Record<string, unknown>;
export type Environment = EventEnvelope["data"]["environment"];
export interface KeyIdentity {
  keyId: string; keyHash: string; apiKeyId: string; tenantId: string; projectId: string;
  environment: Environment; expiresAt: string; allowedServices: string[]; allowedIPs: string[]; allowedOrigins: string[];
  revoked?: false;
}
export type CachedIdentity = KeyIdentity | { revoked: true };
export interface Registration {
  username: string; email: string; password: string; organizationName: string; organizationSlug: string;
}
export interface AnalyticsFilters {
  from: string; to: string; environment?: string; serviceName?: string; endpoint?: string; method?: string;
  statusCode?: number; traceId?: string; page?: number; limit?: number;
}
export type AggregateKind = "overview" | "metrics" | "endpoints";
export interface MetricRow {
  bucket_start?: string | Date; endpoint?: string; method?: string;
  request_count: number | string; success_count: number | string; error_count: number | string;
  retained_count: number | string; latency_sum: number | string; latency_min?: number | string | null;
  latency_max?: number | string | null; p50?: number | string | null; p95?: number | string | null;
  p99?: number | string | null; updated_at?: string | Date;
}
export interface AggregateRow {
  tenant_id: string; project_id: string; environment: string; service_name: string; endpoint: string; method: string; bucket_start: string;
  request_count: number; success_count: number; error_count: number; retained_count: number;
  latency_sum: number; latency_min: number; latency_max: number;
  latency_histogram: Record<string, number>; status_counts: Record<string, number>;
}
export interface Failure extends Error {
  statusCode?: number; status?: number; code?: number | string; type?: string; errors?: Record<string, {message: string}>;
  eventContext?: Pick<EventEnvelope, "eventId" | "tenantId" | "projectId">;
}
declare global {
  namespace Express {
    interface Request { user: UserRecord; client: ClientRecord | null; clientId: string | null; identity: KeyIdentity; }
  }
}
