import { z } from "zod";

const eventSchema = z.object({
  eventId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  timestamp: z.string().datetime({ offset: true }).refine(value => {
    const timestamp = Date.parse(value);
    return timestamp <= Date.now() + 300000 && timestamp >= Date.now() - 30 * 86400000;
  }, "timestamp must be within the last 30 days and no more than 5 minutes ahead").optional(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]),
  path: z.string().min(1).max(500).startsWith("/").regex(/^\/[^\u0000-\u0020\u007f]*$/),
  statusCode: z.number().int().min(100).max(599),
  durationMs: z.number().finite().min(0).max(86400000),
  requestSize: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  responseSize: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  environment: z.enum(["production", "staging", "development", "testing"]).optional(),
  traceId: z.string().max(128).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  tags: z.record(z.string().max(64), z.string().max(256)).refine(tags => Object.keys(tags).length <= 30, "At most 30 tags are allowed").optional(),
});

export default eventSchema;
