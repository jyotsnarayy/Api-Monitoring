import type { ConfirmChannel, ConsumeMessage } from "amqplib";
import rabbitmq from "../../shared/config/rabbitmq.js";
import repository from "./repository/DeadLetterRepository.js";
import { metrics } from "../../shared/observability/metrics.js";

class DeadLetterWorker {
  broker: typeof rabbitmq;
  data: typeof repository;
  onFailure: () => void;
  tasks: Set<Promise<void>>;
  stopping: boolean;
  consumerTag: string | null;
  channel!: ConfirmChannel;
  constructor(broker = rabbitmq, data = repository, onFailure = () => {}) {
    this.broker = broker; this.data = data; this.onFailure = onFailure;
    this.tasks = new Set(); this.stopping = false; this.consumerTag = null;
  }
  async start() {
    this.channel = await this.broker.connect();
    await this.channel.prefetch(10);
    this.channel.once("close", () => { this.consumerTag = null; if (!this.stopping) this.onFailure(); });
    const consumer = await this.channel.consume(`${this.broker.settings.queue}.dlq`, message => {
      if (!message) { this.consumerTag = null; if (!this.stopping) this.onFailure(); return; }
      if (this.stopping) { this.channel.nack(message, false, true); return; }
      const task = this.archive(message);
      this.tasks.add(task);
      task.finally(() => this.tasks.delete(task)).catch(() => {});
    }, { noAck: false });
    this.consumerTag = consumer.consumerTag;
  }
  async archive(message: ConsumeMessage) {
    try {
      await this.data.archive(message, this.broker.settings.queue);
      this.channel.ack(message);
      metrics.deadLetters.inc({ result: "archived" });
    } catch {
      metrics.deadLetters.inc({ result: "archive_failed" });
      if (!this.stopping) this.onFailure();
      await this.channel.close().catch(() => {});
    }
  }
  async stop() {
    this.stopping = true;
    if (this.consumerTag) { await this.channel.cancel(this.consumerTag).catch(() => {}); this.consumerTag = null; }
    await Promise.allSettled([...this.tasks]);
  }
  isReady() { return !this.stopping && Boolean(this.consumerTag) && this.broker.getStatus() === "connected"; }
}
export default DeadLetterWorker;
