import type { CachedIdentity, KeyIdentity } from "../../shared/types.js";
import { metrics } from "../../shared/observability/metrics.js";
import redis from "../../shared/config/redis.js";

class KeyCache {
  connection: typeof redis;
  prefix: string;

  constructor(connection = redis, prefix = "ingest:key:") {
    this.connection = connection;
    this.prefix = prefix;
  }

  async get(keyId: string): Promise<CachedIdentity | null> {
    const value = await this.connection.getClient().get(this.prefix + keyId);
    metrics.cache.inc({ result: value ? "hit" : "miss" });
    return value ? JSON.parse(value) as CachedIdentity : null;
  }

  async remember(keyId: string, identity: KeyIdentity) {
    // A concurrent revocation marker must never be overwritten by a lookup.
    const value = await this.connection.getClient().eval(`
      local existing = redis.call('GET', KEYS[1])
      if existing then return existing end
      redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
      return ARGV[1]
    `, {
      keys: [this.prefix + keyId],
      arguments: [JSON.stringify(identity), String(Math.min(30000, Math.max(1, Date.parse(identity.expiresAt) - Date.now())))],
    });
    return JSON.parse(value as string) as CachedIdentity;
  }

  async revoke(keyId: string, expiresAt: Date | string) {
    const ttl = Math.max(30000, new Date(expiresAt).getTime() - Date.now());
    await this.connection.getClient().set(this.prefix + keyId, JSON.stringify({ revoked: true }), { PX: ttl });
  }
}

export { KeyCache };
export default new KeyCache();
