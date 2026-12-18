import type { ConfirmChannel, ConsumeMessage } from "amqplib";
import type { Failure } from "../../shared/types.js";
import { metrics } from "../../shared/observability/metrics.js";
import config from "../../shared/config/env.js";
import logger from "../../shared/config/logger.js";
import rabbitmq from "../../shared/config/rabbitmq.js";
import processorService from "./ProcessorService.js";

class ProcessorWorker {
  broker: typeof rabbitmq;
  service: typeof processorService;
  prefetch: number;
  onFailure: (error: Error) => void;
  inFlight: Set<Promise<void>>;
  stopping: boolean;
  consumerTag: string | null;
  channel: ConfirmChannel | null;
  constructor({ broker = rabbitmq, service = processorService, prefetch = config.processor.prefetch, onFailure = (_error: Error) => {} } = {}) {
    this.broker = broker;
    this.service = service;
    this.prefetch = prefetch;
    this.onFailure = onFailure;
    this.inFlight = new Set();
    this.stopping = false;
    this.consumerTag = null;
    this.channel = null;
  }

  async start() {
    this.channel = await this.broker.connect();
    await this.channel.prefetch(this.prefetch);
    this.channel.once("close", () => {
      this.consumerTag = null;
      if (!this.stopping) this.onFailure(new Error("Processor channel closed"));
    });
    const consumer = await this.channel.consume(this.broker.settings.queue, message => {
      if (!message) {
        this.consumerTag = null;
        if (!this.stopping) this.onFailure(new Error("Processor consumer cancelled"));
        return;
      }
      if (this.stopping) {
        this.channel!.nack(message, false, true);
        return;
      }
      const task = this.handle(message, this.channel!);
      this.inFlight.add(task);
      task.finally(() => this.inFlight.delete(task)).catch(() => {});
    }, { noAck: false });
    this.consumerTag = consumer.consumerTag;
    logger.info("Processor consuming events");
  }

  async handle(message: ConsumeMessage, channel: ConfirmChannel) {
    const finishDuration = metrics.processorDuration.startTimer();
    const rawRetry = message.properties.headers?.["x-retry-count"];
    const retryCount = rawRetry === undefined ? 0 : rawRetry;
    const retryDelays = this.broker.settings.retryDelays || config.rabbitmq.retryDelays;
    const validRetry = Number.isInteger(retryCount) && retryCount >= 0 && retryCount <= retryDelays.length;
    try {
      try {
        if (!validRetry) throw Object.assign(new Error("Invalid retry metadata"), { statusCode: 400 });
        const result = await this.service.process(message.content);
        metrics.processor.inc({ result: result?.inserted === false ? "duplicate" : "stored" });
      } catch (caught) {
        const error = caught as Failure;
        const permanent = error.statusCode === 400 || error.name === "ValidationError";
        const retry = !permanent && validRetry && retryCount < retryDelays.length;
        const queue = retry ? `${this.broker.settings.queue}.retry.${retryCount + 1}` : `${this.broker.settings.queue}.dlq`;
        const metadata = {
          ...(error.eventContext ? {
            "x-event-id": error.eventContext.eventId,
            "x-tenant-id": error.eventContext.tenantId,
            "x-project-id": error.eventContext.projectId,
          } : {}),
          "x-retry-count": retry ? retryCount + 1 : validRetry ? retryCount : 0,
          "x-failure-reason": permanent ? "Invalid event envelope or retry metadata" : "Event persistence failed",
          "x-original-queue": this.broker.settings.queue,
          "x-failed-at": new Date().toISOString(),
        };
        await this.broker.publishMessage(message.content, {
          messageId: message.properties.messageId,
          type: message.properties.type,
          headers: metadata,
        }, "", queue);
        metrics.processor.inc({ result: retry ? "retry" : "dlq" });
        logger.warn(retry ? "Event scheduled for retry" : "Event moved to DLQ", {
          retryCount: metadata["x-retry-count"], queue,
        });
      }
      // Required persistence or a confirmed handoff must finish before acknowledging.
      channel.ack(message);
    } catch {
      // Close the channel to requeue unacknowledged work without a hot retry loop.
      if (!this.stopping) this.onFailure(new Error("Processor acknowledgement or handoff failed"));
      await channel.close().catch(() => {});
    } finally { finishDuration(); }
  }

  async stop() {
    this.stopping = true;
    if (this.consumerTag) {
      await this.channel!.cancel(this.consumerTag).catch(() => {});
      this.consumerTag = null;
    }
    await Promise.allSettled([...this.inFlight]);
  }

  isReady() {
    return !this.stopping && Boolean(this.consumerTag) && this.broker.getStatus() === "connected";
  }
}

export default ProcessorWorker;
