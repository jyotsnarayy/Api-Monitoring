import type { ChannelModel, ConfirmChannel, Options } from "amqplib";
import type { EventEnvelope } from "../types.js";
import { metrics } from "../observability/metrics.js";
import { randomUUID } from "node:crypto";
import config from "./env.js";
import logger from "./logger.js";
import amqp from "amqplib";
import AppError from "../utils/AppError.js";

class RabbitMQConnection {
  settings: typeof config.rabbitmq;
  connection: ChannelModel | null;
  channel: ConfirmChannel | null;
  connecting: Promise<ConfirmChannel> | null;
  pending: Map<string, (error?: unknown) => void>;
  writable: boolean;
  blocked: boolean;
  failures: number;
  openUntil: number;
  probing: boolean;
  constructor(settings = config.rabbitmq) {
    this.settings = settings;
    this.connection = null;
    this.channel = null;
    this.connecting = null;
    this.pending = new Map();
    this.writable = true;
    this.blocked = false;
    this.failures = 0;
    this.openUntil = 0;
    this.probing = false;
  }

  async connect(): Promise<ConfirmChannel> {
    if (this.channel) return this.channel;
    if (this.connecting) return this.connecting;
    this.connecting = this.initialize();
    try {
      return await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async initialize(): Promise<ConfirmChannel> {
    let connection: ChannelModel | undefined;
    const oldConnection = this.connection;
    this.connection = null;
    if (oldConnection) await oldConnection.close().catch(() => {});
    try {
      connection = await amqp.connect(this.settings.url, { timeout: this.settings.confirmTimeoutMs });
      connection.on("error", () => logger.error("RabbitMQ connection error"));
      connection.on("blocked", () => { this.blocked = true; });
      connection.on("unblocked", () => { this.blocked = false; });
      connection.on("close", () => {
        if (this.connection === connection) {
          this.connection = null;
          this.channel = null;
          this.rejectPending();
        }
      });
      const channel = await connection.createConfirmChannel();
      channel.on("error", () => logger.error("RabbitMQ channel error"));
      channel.on("close", () => {
        if (this.channel === channel) {
          this.channel = null;
          this.rejectPending();
        }
      });
      channel.on("drain", () => { this.writable = true; });
      channel.on("return", message => {
        this.pending.get(message.properties.correlationId)?.(new Error("Event was not routed"));
      });
      const dlqName = `${this.settings.queue}.dlq`;
      await channel.assertExchange(this.settings.exchange, "topic", { durable: true });
      await channel.assertQueue(dlqName, { durable: true });
      await channel.assertQueue(this.settings.queue, {
        durable: true,
        arguments: { "x-dead-letter-exchange": "", "x-dead-letter-routing-key": dlqName },
      });
      await channel.bindQueue(this.settings.queue, this.settings.exchange, "api.request.completed");
      const retryDelays = this.settings.retryDelays || config.rabbitmq.retryDelays;
      for (const [index, delay] of retryDelays.entries()) {
        await channel.assertQueue(`${this.settings.queue}.retry.${index + 1}`, {
          durable: true,
          arguments: {
            "x-message-ttl": delay,
            "x-dead-letter-exchange": "",
            "x-dead-letter-routing-key": this.settings.queue,
          },
        });
      }
      this.connection = connection;
      this.channel = channel;
      this.writable = true;
      this.blocked = false;
      logger.info("RabbitMQ connected");
      return channel;
    } catch (error) {
      if (connection) await connection.close().catch(() => {});
      throw error;
    }
  }

  rejectPending() {
    for (const finish of this.pending.values()) finish(new Error("RabbitMQ disconnected"));
  }

  async publishEvent(event: EventEnvelope) {
    return this.publishMessage(Buffer.from(JSON.stringify(event)), {
      messageId: event.eventId, type: event.eventType,
    });
  }

  async publishMessage(content: Buffer, properties: Options.Publish = {}, exchange = this.settings.exchange, routingKey = "api.request.completed") {
    if (Date.now() < this.openUntil || this.probing) throw new AppError("Event broker unavailable", 503);
    if (this.blocked || !this.writable || this.pending.size >= this.settings.maxPending) {
      throw new AppError("Event broker is busy", 503);
    }
    const probe = this.openUntil > 0;
    if (probe) this.probing = true;
    try {
      const channel = await this.connect();
      // Recheck after connection establishment because concurrent publishers may have filled the buffer.
      if (this.blocked || !this.writable || this.pending.size >= this.settings.maxPending) {
        throw new AppError("Event broker is busy", 503);
      }
      await new Promise<void>((resolve, reject) => {
        const correlationId = randomUUID();
        const finish = (error?: unknown) => {
          if (!this.pending.delete(correlationId)) return;
          clearTimeout(timer);
          error ? reject(error) : resolve();
        };
        const timer = setTimeout(() => {
          finish(new Error("Publisher confirmation timed out"));
          channel.close().catch(() => {});
        }, this.settings.confirmTimeoutMs);
        this.pending.set(correlationId, finish);
        try {
          this.writable = channel.publish(exchange, routingKey, content, {
            ...properties,
            persistent: true, mandatory: true, contentType: "application/json",
            correlationId,
          }, finish);
        } catch (error) {
          finish(error);
        }
      });
      metrics.publish.inc({ result: "confirmed" });
      this.failures = 0;
      this.openUntil = 0;
    } catch {
      metrics.publish.inc({ result: "failed" });
      this.failures += 1;
      if (probe || this.failures >= 5) this.openUntil = Date.now() + 30000;
      throw new AppError("Event broker unavailable", 503);
    } finally {
      if (probe) this.probing = false;
    }
  }

  getChannel() {
    return this.channel;
  }

  getStatus() {
    return this.connection && this.channel && !this.blocked ? "connected" : "disconnected";
  }

  async close() {
    const channel = this.channel;
    const connection = this.connection;
    this.channel = null;
    this.connection = null;
    this.rejectPending();
    try {
      if (channel) await channel.close();
    } finally {
      if (connection) await connection.close();
    }
  }
}

export { RabbitMQConnection };
export default new RabbitMQConnection();
