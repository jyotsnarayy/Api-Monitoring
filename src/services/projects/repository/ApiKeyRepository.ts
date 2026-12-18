import type { KeyRecord, Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import BaseRepository from "../../auth/routes/BaseRepository.js";
import ApiKey from "../../../shared/models/ApiKey.js";
import AppError from "../../../shared/utils/AppError.js";

class ApiKeyRepository extends BaseRepository<typeof ApiKey> {
  constructor() {
    super(ApiKey);
  }

  scope(clientId: Id, projectId: string) {
    if (!mongoose.isObjectIdOrHexString(clientId) || !mongoose.isObjectIdOrHexString(projectId)) {
      throw new AppError("Organization and project scope are required", 403);
    }
    return { clientId, projectId };
  }

  async create(clientId: Id, projectId: string, userId: Id, { keyId, keyHash, keyPrefix, name, environment, expiresAt }: Pick<KeyRecord, "keyId" | "keyHash" | "keyPrefix" | "name" | "environment" | "expiresAt">) {
    return this.model.create({
      ...this.scope(clientId, projectId), createdBy: userId,
      keyId, keyHash, keyPrefix, name, environment, expiresAt,
    });
  }

  async findAll(clientId: Id, projectId: string, page: number, limit: number) {
    const filter = this.scope(clientId, projectId);
    const [keys, total] = await Promise.all([
      this.model.find(filter).select("keyId projectId name keyPrefix environment isActive expiresAt createdAt")
        .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
      this.model.countDocuments(filter),
    ]);
    return { keys, total };
  }

  async findById(clientId: Id, projectId: string, keyId: string) {
    return this.model.findOne({ ...this.scope(clientId, projectId), keyId });
  }

  async revoke(clientId: Id, projectId: string, keyId: string) {
    return this.model.findOneAndUpdate(
      { ...this.scope(clientId, projectId), keyId },
      { $set: { isActive: false } },
      { returnDocument: "after" },
    );
  }
}

export default new ApiKeyRepository();
