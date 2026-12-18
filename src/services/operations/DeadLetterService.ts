import type { Input, UserRecord } from "../../shared/types.js";
import repository from "./repository/DeadLetterRepository.js";
import alerts, { pagination } from "./AlertService.js";
import rabbitmq from "../../shared/config/rabbitmq.js";
import envelopeSchema from "../processor/eventEnvelopeSchema.js";
import AppError from "../../shared/utils/AppError.js";
import { metrics } from "../../shared/observability/metrics.js";

class DeadLetterService {
  data: typeof repository;
  authorization: typeof alerts;
  broker: typeof rabbitmq;

  constructor(data = repository, authorization = alerts, broker = rabbitmq) { this.data = data; this.authorization = authorization; this.broker = broker; }
  id(id: string) { if (!/^[a-f0-9]{64}$/.test(id)) throw new AppError("Invalid dead-letter ID", 400); }
  async list(user: UserRecord, projectId: string, query: Input = {}) {
    const clientId = await this.authorization.scope(user, projectId, true);
    const { page, limit } = pagination(query);
    const status = query.status || "pending";
    if (typeof status !== "string" || !["pending", "replaying", "replayed", "discarded"].includes(status)) throw new AppError("Invalid dead-letter status", 400);
    return { ...await this.data.list(clientId, projectId, status, page, limit), page, limit };
  }
  parse(item: { payload?: Buffer | { buffer: Uint8Array } }) {
    try { return envelopeSchema.safeParse(JSON.parse((Buffer.isBuffer(item.payload) ? item.payload : Buffer.from(item.payload!.buffer)).toString("utf8"))); }
    catch { return { success: false as const, error: undefined }; }
  }
  async detail(user: UserRecord, projectId: string, id: string) {
    const clientId = await this.authorization.scope(user, projectId, true);
    this.id(id);
    const item = await this.data.find(clientId, projectId, id);
    if (!item) throw new AppError("Dead letter not found", 404);
    const parsed = this.parse(item);
    const { payload, replayOwner, leaseUntil, __v, ...metadata } = item;
    return { ...metadata, replayable: parsed.success, event: parsed.success ? parsed.data : null,
      validationErrors: parsed.success ? [] : parsed.error?.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) || [{ message: "Invalid JSON envelope" }] };
  }
  async replay(user: UserRecord, projectId: string, id: string) {
    const clientId = await this.authorization.scope(user, projectId, true);
    this.id(id);
    const existing = await this.data.find(clientId, projectId, id);
    if (!existing) throw new AppError("Dead letter not found", 404);
    const parsed = this.parse(existing);
    if (!parsed.success) throw new AppError("Invalid envelopes require operator repair before replay", 400);
    const claim = await this.data.claim(clientId, projectId, id);
    if (!claim) throw new AppError("Dead letter is already replayed or being replayed", 409);
    try {
      await this.broker.publishEvent(parsed.data);
      await this.data.finish(claim, true);
      metrics.deadLetters.inc({ result: "replayed" });
      return { id, status: "replayed" };
    } catch {
      await this.data.finish(claim, false).catch(() => {});
      throw new AppError("Replay could not be confirmed; retry later", 503);
    }
  }
  async discard(user: UserRecord, projectId: string, id: string) {
    const clientId = await this.authorization.scope(user, projectId, true);
    this.id(id);
    const existing = await this.data.find(clientId, projectId, id);
    if (!existing) throw new AppError("Dead letter not found", 404);
    if (!await this.data.discard(clientId, projectId, id)) throw new AppError("Dead letter is currently being replayed or already replayed", 409);
    metrics.deadLetters.inc({ result: "discarded" });
    return { id, status: "discarded" };
  }
}
export { DeadLetterService };
export default new DeadLetterService();
