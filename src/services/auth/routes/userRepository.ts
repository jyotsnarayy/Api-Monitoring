import type { Registration, Id } from "../../../shared/types.js";
import mongoose from "mongoose";
import BaseRepository from "./BaseRepository.js";
import User from "../../../shared/models/User.js";
import Client from "../../../shared/models/Client.js";

class MongoUserRepository extends BaseRepository<typeof User> {
  constructor() {
    super(User);
  }

  async create(userData: Partial<Registration> & { _id?: Id; clientId?: Id; role?: string; permissions?: Record<string, boolean> }, options: mongoose.SaveOptions = {}) {
    const user = new this.model(userData);
    return user.save(options);
  }

  async createOrganizationAdmin({ username, email, password, organizationName, organizationSlug }: Registration) {
    const session = await mongoose.startSession();
    try {
      return await session.withTransaction(async () => {
        const userId = new mongoose.Types.ObjectId();
        const client = new Client({
          name: organizationName,
          slug: organizationSlug,
          email,
          createdBy: userId,
        });
        await client.save({ session });
        const user = await this.create({
          _id: userId,
          username,
          email,
          password,
          clientId: client._id,
          role: "client_admin",
          permissions: {
            canCreateApiKeys: true,
            canManageUsers: true,
            canViewAnalytics: true,
            canExportData: true,
          },
        }, { session });
        return { user, client };
      });
    } finally {
      await session.endSession();
    }
  }

  async findById(userId: Id) {
    return this.model.findOne({ _id: userId, isActive: true });
  }

  async findByUsername(username: string) {
    return this.model.findOne({ username, isActive: true });
  }

  async findByEmail(email: string) {
    return this.model.findOne({ email, isActive: true }).select("+password");
  }

  async findClient(clientId: Id) {
    return Client.findOne({ _id: clientId, isActive: true });
  }

  async findAll(clientId: Id) {
    if (!clientId) throw new Error("Client scope is required");
    return this.model.find({ clientId, isActive: true });
  }
}

export default new MongoUserRepository();
