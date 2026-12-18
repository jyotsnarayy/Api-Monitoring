import type { Failure, EventEnvelope } from "../../../shared/types.js";
import mongoose from "mongoose";
import AppError from "../../../shared/utils/AppError.js";
import ApiHit from "../../../shared/models/ApiHits.js";

class EventRepository {
  async persist(event: EventEnvelope) {
    if (!mongoose.isObjectIdOrHexString(event.tenantId) || !mongoose.isObjectIdOrHexString(event.projectId)) {
      throw new AppError("Organization and project scope are required", 400);
    }
    const filter = { clientId: event.tenantId, eventId: event.eventId };
    const data = event.data;
    const document = {
      ...filter, projectId: event.projectId, apiKeyId: event.apiKeyId,
      eventVersion: event.eventVersion, timestamp: new Date(event.occurredAt), receivedAt: new Date(event.receivedAt),
      serviceName: data.tags?.service || "default", endpoint: data.path, method: data.method,
      statusCode: data.statusCode, latencyMs: data.durationMs, environment: data.environment,
      sampleRate: event.sampleRate, requestSize: data.requestSize, responseSize: data.responseSize,
      traceId: data.traceId, tags: data.tags, createdAt: new Date(), updatedAt: new Date(),
    };
    try {
      const result = await ApiHit.updateOne(filter, { $setOnInsert: document }, {
        upsert: true, runValidators: true, timestamps: false, maxTimeMS: 5000, writeConcern: { w: "majority", wtimeout: 5000 },
      });
      return { inserted: result.upsertedCount === 1 };
    } catch (caught) {
      const error = caught as Failure & { keyPattern?: Record<string, number> };
      // Concurrent deliveries can race on the unique tenant/event index.
      if (error.code === 11000 && error.keyPattern?.clientId && error.keyPattern?.eventId &&
          await ApiHit.exists(filter).maxTimeMS(5000)) {
        return { inserted: false };
      }
      throw error;
    }
  }
}

export default new EventRepository();
