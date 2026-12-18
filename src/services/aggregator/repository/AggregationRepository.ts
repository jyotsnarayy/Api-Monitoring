import type { Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import Client from "../../../shared/models/Client.js";
import Project from "../../../shared/models/Project.js";
import ApiHit from "../../../shared/models/ApiHits.js";
import AppError from "../../../shared/utils/AppError.js";

class AggregationRepository {
  scope(tenantId: Id, projectId: string) {
    if (!mongoose.isObjectIdOrHexString(tenantId) || !mongoose.isObjectIdOrHexString(projectId)) {
      throw new AppError("Organization and project scope are required", 403);
    }
    return { clientId: tenantId, projectId };
  }

  async *projects() {
    for await (const client of Client.find({ isActive: true }).select("_id").lean().cursor()) {
      for await (const project of Project.find({ clientId: client._id, isActive: true }).select("_id").lean().cursor()) {
        yield { tenantId: String(client._id), projectId: String(project._id) };
      }
    }
  }

  async pending(tenantId: Id, projectId: string, limit: number) {
    return ApiHit.find({ ...this.scope(tenantId, projectId), aggregatedAt: null })
      .select("_id timestamp").sort({ _id: 1 }).limit(limit).maxTimeMS(5000).lean();
  }

  events(tenantId: Id, projectId: string, start: Date) {
    return ApiHit.find({ ...this.scope(tenantId, projectId), timestamp: { $gte: start, $lt: new Date(start.getTime() + 60000) } })
      .select("environment serviceName endpoint method statusCode latencyMs sampleRate").maxTimeMS(10000).lean().cursor();
  }

  async mark(tenantId: Id, projectId: string, ids: Id[]) {
    await ApiHit.updateMany({ ...this.scope(tenantId, projectId), _id: { $in: ids } },
      { $set: { aggregatedAt: new Date() } }, { timestamps: false, writeConcern: { w: "majority", wtimeout: 5000 } });
  }
}

export default new AggregationRepository();
