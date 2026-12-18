import type { RuleRecord, Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import Client from "../../../shared/models/Client.js";
import Project from "../../../shared/models/Project.js";
import Rule from "../../../shared/models/AlertRule.js";
import Incident from "../../../shared/models/AlertIncident.js";
import AppError from "../../../shared/utils/AppError.js";

class AlertRepository {
  scope(clientId: Id, projectId: string) {
    if (!mongoose.isObjectIdOrHexString(clientId) || !mongoose.isObjectIdOrHexString(projectId)) throw new AppError("Organization and project scope are required", 403);
    return { clientId, projectId };
  }
  async create(clientId: Id, projectId: string, userId: Id, rule: Pick<RuleRecord, "name" | "metric" | "operator" | "threshold" | "durationMinutes" | "minRequests"> & Partial<Pick<RuleRecord, "environment" | "endpoint" | "method">>) {
    return Rule.create({ ...rule, ...this.scope(clientId, projectId), createdBy: userId });
  }
  async list(clientId: Id, projectId: string, page: number, limit: number, incidents = false) {
    const filter = this.scope(clientId, projectId);
    const [items, total] = await Promise.all([
      (incidents ? Incident.find(filter).select("-evaluationOwner -leaseUntil -__v").sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean() : Rule.find(filter).select("-evaluationOwner -leaseUntil -__v").sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean()),
      (incidents ? Incident.countDocuments(filter) : Rule.countDocuments(filter)),
    ]);
    return { items, total };
  }
  async enabled(clientId: Id, projectId: string, ruleId: string, enabled: boolean) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const filter = { ...this.scope(clientId, projectId), _id: ruleId };
        const rule = await Rule.findOne(filter).session(session);
        if (!rule) return null;
        if (rule.enabled === enabled) return rule;
        if (!enabled && rule.activeIncidentId) await Incident.updateOne({ ...this.scope(clientId, projectId), _id: rule.activeIncidentId, status: "open" }, { $set: { status: "resolved", resolvedAt: new Date(), expiresAt: new Date(Date.now() + 90 * 86400000) } }, { session });
        return Rule.findOneAndUpdate(filter, { $set: {
          enabled, condition: false, evaluatedThrough: null, activeIncidentId: null, evaluationOwner: null, leaseUntil: new Date(0),
        } }, { returnDocument: "after", session });
      });
    } finally { await session.endSession(); }
  }
  async *rules() {
    for await (const client of Client.find({ isActive: true }).select("_id").lean().cursor()) {
      for await (const project of Project.find({ clientId: client._id, isActive: true }).select("_id").lean().cursor()) {
        for await (const rule of Rule.find({ clientId: client._id, projectId: project._id, enabled: true }).lean().cursor()) yield rule;
      }
    }
  }
  async claim(rule: RuleRecord, end: Date) {
    return Rule.findOneAndUpdate({ ...this.scope(rule.clientId, String(rule.projectId)), _id: rule._id, enabled: true,
      leaseUntil: { $lt: new Date() }, $or: [{ evaluatedThrough: null }, { evaluatedThrough: { $lt: end } }],
    }, { $set: { evaluationOwner: randomUUID(), leaseUntil: new Date(Date.now() + 60000) } }, { returnDocument: "after" }).lean();
  }
  async release(rule: RuleRecord) {
    await Rule.updateOne({ ...this.scope(rule.clientId, String(rule.projectId)), _id: rule._id, evaluationOwner: rule.evaluationOwner }, { $set: { leaseUntil: new Date(0), evaluationOwner: null } });
  }
  async complete(claim: RuleRecord, result: { condition: boolean; value: number }, start: Date, end: Date) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const scope = this.scope(claim.clientId, String(claim.projectId));
        const rule = await Rule.findOne({ ...scope, _id: claim._id, enabled: true, evaluationOwner: claim.evaluationOwner }).session(session);
        if (!rule) return "unchanged";
        let transition = "unchanged";
        if (result.condition && !rule.condition) {
          const [incident] = await Incident.create([{ ...scope, ruleId: rule._id, name: rule.name,
            metric: rule.metric, operator: rule.operator, threshold: rule.threshold, observedValue: result.value,
            firedAt: new Date(), windowStart: start, windowEnd: end,
          }], { session });
          rule.activeIncidentId = incident._id;
          transition = "fired";
        } else if (!result.condition && rule.condition && rule.activeIncidentId) {
          await Incident.updateOne({ ...scope, _id: rule.activeIncidentId, status: "open" }, { $set: { status: "resolved", resolvedAt: new Date(), expiresAt: new Date(Date.now() + 90 * 86400000) } }, { session });
          rule.activeIncidentId = null;
          transition = "resolved";
        }
        rule.condition = result.condition;
        rule.evaluatedThrough = end;
        rule.evaluationOwner = null;
        rule.leaseUntil = new Date(0);
        await rule.save({ session });
        return transition;
      });
    } finally { await session.endSession(); }
  }
}
export default new AlertRepository();
