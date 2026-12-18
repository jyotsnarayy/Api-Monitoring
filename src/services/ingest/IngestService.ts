import type { EventInput, EventEnvelope, Input, KeyIdentity } from "../../shared/types.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";
import config from "../../shared/config/env.js";
import rabbitmq from "../../shared/config/rabbitmq.js";
import redis from "../../shared/config/redis.js";
import AppError from "../../shared/utils/AppError.js";
import repository from "./repository/IngestRepository.js";
import keyCache from "./KeyCache.js";
import eventSchema from "./eventSchema.js";

class IngestService {
  repository: typeof repository;
  cache: typeof keyCache;
  redis: typeof redis;
  publisher: Pick<typeof rabbitmq, "publishEvent">;
  settings: typeof config.ingest;
  random: () => number;

  constructor(options: Partial<Pick<IngestService, "repository" | "cache" | "redis" | "publisher" | "settings" | "random">> = {}) {
    this.repository = options.repository || repository;
    this.cache = options.cache || keyCache;
    this.redis = options.redis || redis;
    this.publisher = options.publisher || rabbitmq;
    this.settings = options.settings || config.ingest;
    this.random = options.random || Math.random;
  }

  async authenticate(rawKey: unknown, { ip, origin }: { ip?: string; origin?: string } = {}) {
    const match = typeof rawKey === "string" && /^am_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([0-9a-f]{64})$/.exec(rawKey);
    if (!match) throw new AppError("Invalid API key", 401);
    const keyId = match[1];
    const keyHash = createHash("sha256").update(rawKey).digest("hex");
    let identity;
    try {
      identity = await this.cache.get(keyId);
      if (!identity) {
        identity = await this.repository.resolveKey(keyId, keyHash);
        if (identity) identity = await this.cache.remember(keyId, identity);
      }
    } catch {
      throw new AppError("Key validation unavailable", 503);
    }
    if (!identity || identity.revoked || Date.parse(identity.expiresAt) <= Date.now() ||
        typeof identity.keyHash !== "string" || identity.keyHash.length !== 64 ||
        !timingSafeEqual(Buffer.from(identity.keyHash, "hex"), Buffer.from(keyHash, "hex"))) {
      throw new AppError("Invalid or expired API key", 401);
    }
    if (identity.allowedOrigins?.length && !identity.allowedOrigins.includes("*") && !identity.allowedOrigins.includes(origin || "")) {
      throw new AppError("Origin is not allowed", 403);
    }
    if (identity.allowedIPs?.length && !this.allowedIP(ip, identity.allowedIPs)) {
      throw new AppError("IP is not allowed", 403);
    }
    return identity;
  }

  allowedIP(ip: string | undefined, ranges: string[]) {
    const address = ip?.startsWith("::ffff:") ? ip.slice(7) : ip;
    if (!isIP(address || "")) return false;
    const list = new BlockList();
    try {
      for (const range of ranges) {
        const [network, prefix] = range.split("/");
        const type = isIP(network) === 6 ? "ipv6" : "ipv4";
        if (prefix === undefined) list.addAddress(network, type);
        else list.addSubnet(network, Number(prefix), type);
      }
      return list.check(address!, isIP(address!) === 6 ? "ipv6" : "ipv4");
    } catch {
      return false;
    }
  }

  async rateLimit(identity: KeyIdentity) {
    let result;
    try {
      result = await this.redis.getClient().eval(`
        local count = redis.call('INCR', KEYS[1])
        if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
        return {count, redis.call('PTTL', KEYS[1])}
      `, { keys: [`ingest:rate:${identity.tenantId}`], arguments: [String(this.settings.windowMs)] }) as [number, number];
    } catch {
      throw new AppError("Rate limiting unavailable", 503);
    }
    if (Number(result[0]) > this.settings.maxEvents) {
      const error = new AppError("Event rate limit exceeded", 429);
      error.retryAfter = Math.max(1, Math.ceil(Number(result[1]) / 1000));
      throw error;
    }
  }

  redact(data: EventInput) {
    const path = data.path.split(/[?#]/, 1)[0].split("/").map(segment => {
      if (/^\d+$/.test(segment) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment) || /^[0-9a-f]{24}$/i.test(segment)) return ":id";
      return segment;
    }).join("/");
    const tags = Object.fromEntries(Object.entries(data.tags || {}).map(([key, value]) => [
      key, /authorization|cookie|password|secret|token|api[-_]?key|session|email|phone|credit|card|ssn/i.test(key) ? "[REDACTED]" : value,
    ]));
    return { ...data, path, tags };
  }

  async ingest(identity: KeyIdentity, body: Input) {
    const result = eventSchema.safeParse(body);
    if (!result.success) {
      throw new AppError("Invalid event", 400, result.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })));
    }
    const data = result.data;
    if (data.environment && data.environment !== identity.environment) throw new AppError("Event environment does not match API key", 400);
    if (identity.allowedServices?.length && !identity.allowedServices.includes(data.tags?.service || "")) throw new AppError("Service is not allowed", 403);
    const eventId = data.eventId || randomUUID();
    const keep = data.statusCode >= 400 || data.durationMs >= this.settings.slowRequestMs || this.random() < this.settings.sampleRate;
    if (!keep) return { eventId, sampled: true };
    const { timestamp, eventId: ignoredId, ...safeData } = this.redact(data);
    const now = new Date().toISOString();
    const envelope: EventEnvelope = {
      eventId, eventType: "api.request.completed", eventVersion: 1,
      tenantId: identity.tenantId, projectId: identity.projectId, apiKeyId: identity.apiKeyId,
      occurredAt: timestamp || now, receivedAt: now,
      sampleRate: data.statusCode >= 400 || data.durationMs >= this.settings.slowRequestMs ? 1 : this.settings.sampleRate,
      data: { ...safeData, environment: identity.environment },
    };
    await this.publisher.publishEvent(envelope);
    return { eventId, sampled: false };
  }
}

export { IngestService };
export default new IngestService();
