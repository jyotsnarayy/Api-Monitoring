import type { DeadLetterRecord, Failure, Id } from "../../../shared/types.js";
import type { ConsumeMessage } from "amqplib";
import { createHash, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import DeadLetter from "../../../shared/models/DeadLetter.js";
import Project from "../../../shared/models/Project.js";
import AppError from "../../../shared/utils/AppError.js";

class DeadLetterRepository {
  scope(clientId: Id, projectId: string) {
    if (!mongoose.isObjectIdOrHexString(clientId) || !mongoose.isObjectIdOrHexString(projectId)) throw new AppError("Organization and project scope are required", 403);
    return { clientId, projectId };
  }
  async archive(message: ConsumeMessage, queue: string) {
    if (message.content.length > 8 * 1024 * 1024) throw new Error("DLQ payload requires operator inspection");
    const id = createHash("sha256").update(queue).update(message.content).digest("hex");
    let event;
    try { event = JSON.parse(message.content.toString("utf8")); } catch { event = null; }
    let scope: { clientId: Id | null; projectId: Id | null } = { clientId: null, projectId: null };
    if (mongoose.isObjectIdOrHexString(event?.tenantId) && mongoose.isObjectIdOrHexString(event?.projectId) &&
        await Project.exists({ _id: event.projectId, clientId: event.tenantId })) {
      scope = this.scope(event.tenantId, event.projectId);
    }
    const headers = message.properties.headers || {};
    const failed = Date.parse(headers["x-failed-at"]);
    const failedAt = Number.isFinite(failed) ? new Date(failed) : new Date();
    const reason = headers["x-failure-reason"] === "Invalid event envelope or retry metadata" ? "Invalid event envelope or retry metadata" : "Event persistence failed";
    try {
      await DeadLetter.findOneAndUpdate({ _id: id, $or: [{ failedAt: { $lt: failedAt } }, { failedAt: { $exists: false } }] }, {
        $set: { ...scope, payload: message.content, eventId: typeof event?.eventId === "string" ? event.eventId.slice(0, 128) : undefined,
          failureReason: reason, retryCount: Number.isInteger(headers["x-retry-count"]) ? headers["x-retry-count"] : 0,
          originalQueue: queue, failedAt, status: "pending" },
        $unset: { replayOwner: 1, leaseUntil: 1, expiresAt: 1, replayedAt: 1, discardedAt: 1 },
      }, { upsert: true, writeConcern: { w: "majority", wtimeout: 5000 } });
    } catch (error) { if ((error as Failure).code !== 11000) throw error; }
    return id;
  }
  async list(clientId: Id, projectId: string, status: string, page: number, limit: number) {
    const filter = { ...this.scope(clientId, projectId), status };
    const [items, total] = await Promise.all([
      DeadLetter.find(filter).select("-replayOwner -leaseUntil -__v").sort({ failedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      DeadLetter.countDocuments(filter),
    ]);
    return { items, total };
  }
  async find(clientId: Id, projectId: string, id: string) {
    return DeadLetter.findOne({ ...this.scope(clientId, projectId), _id: id }).select("+payload").lean();
  }
  async claim(clientId: Id, projectId: string, id: string) {
    return DeadLetter.findOneAndUpdate({ ...this.scope(clientId, projectId), _id: id,
      $or: [{ status: { $in: ["pending", "discarded"] } }, { status: "replaying", leaseUntil: { $lt: new Date() } }],
    }, { $set: { status: "replaying", replayOwner: randomUUID(), leaseUntil: new Date(Date.now() + 60000) }, $unset: { expiresAt: 1 } }, { returnDocument: "after" }).select("+payload").lean();
  }
  async finish(item: Pick<DeadLetterRecord, "_id" | "clientId" | "projectId" | "replayOwner">, published: boolean) {
    await DeadLetter.updateOne({ ...this.scope(item.clientId!, String(item.projectId)), _id: item._id, status: "replaying", replayOwner: item.replayOwner }, {
      $set: { status: published ? "replayed" : "pending", ...(published ? { replayedAt: new Date(), expiresAt: new Date(Date.now() + 30 * 86400000) } : {}) },
      $unset: { replayOwner: 1, leaseUntil: 1 },
    });
  }
  async discard(clientId: Id, projectId: string, id: string) {
    return DeadLetter.findOneAndUpdate({ ...this.scope(clientId, projectId), _id: id, status: { $in: ["pending", "discarded"] } }, {
      $set: { status: "discarded", discardedAt: new Date(), expiresAt: new Date(Date.now() + 30 * 86400000) },
    }, { returnDocument: "after" }).lean();
  }
}
export default new DeadLetterRepository();
