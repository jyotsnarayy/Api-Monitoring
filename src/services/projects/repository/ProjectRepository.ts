import type { Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import BaseRepository from "../../auth/routes/BaseRepository.js";
import Project from "../../../shared/models/Project.js";
import AppError from "../../../shared/utils/AppError.js";

class ProjectRepository extends BaseRepository<typeof Project> {
  constructor() {
    super(Project);
  }

  scope(clientId: Id) {
    if (!mongoose.isObjectIdOrHexString(clientId)) throw new AppError("Organization scope is required", 403);
    return { clientId };
  }

  async create(clientId: Id, userId: Id, { name, slug, description }: { name: string; slug: string; description: string }) {
    return this.model.create({ ...this.scope(clientId), createdBy: userId, name, slug, description });
  }

  async findById(clientId: Id, projectId: string) {
    return this.model.findOne({ ...this.scope(clientId), _id: projectId, isActive: true });
  }

  async findAll(clientId: Id, page: number, limit: number) {
    const filter = { ...this.scope(clientId), isActive: true };
    const [projects, total] = await Promise.all([
      this.model.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
      this.model.countDocuments(filter),
    ]);
    return { projects, total };
  }
}

export default new ProjectRepository();
