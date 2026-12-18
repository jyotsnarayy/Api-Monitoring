import { z } from "zod";
import eventSchema from "../ingest/eventSchema.js";

const objectId = z.string().regex(/^[0-9a-f]{24}$/i);

const eventEnvelopeSchema = z.object({
  eventId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  eventType: z.literal("api.request.completed"),
  eventVersion: z.literal(1),
  tenantId: objectId,
  projectId: objectId,
  apiKeyId: objectId,
  occurredAt: z.string().datetime({ offset: true }),
  receivedAt: z.string().datetime({ offset: true }),
  sampleRate: z.number().finite().gt(0).max(1),
  data: eventSchema.omit({ eventId: true, timestamp: true }).extend({
    environment: z.enum(["production", "staging", "development", "testing"]),
  }),
});

export default eventEnvelopeSchema;
