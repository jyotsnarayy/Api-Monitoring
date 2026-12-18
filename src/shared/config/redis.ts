import { createClient } from "redis";
import config from "./env.js";
import logger from "./logger.js";

class RedisConnection {
  client: ReturnType<typeof createClient>;
  constructor(url = config.redis.url) {
    this.client = createClient({
      url,
      disableOfflineQueue: true,
      socket: { connectTimeout: 2000, reconnectStrategy: retries => Math.min(100 * (retries + 1), 2000) },
      commandsQueueMaxLength: 1000,
    });
    this.client.on("error", () => logger.warn("Redis unavailable"));
  }

  async connect() {
    if (!this.client.isOpen) await this.client.connect();
  }

  getClient() {
    if (!this.client.isReady) throw new Error("Redis unavailable");
    return this.client.withCommandOptions({ timeout: 2000 });
  }

  getStatus() {
    return this.client.isReady ? "connected" : "disconnected";
  }

  async close() {
    if (this.client.isOpen) this.client.destroy();
  }
}

export { RedisConnection };
export default new RedisConnection();
