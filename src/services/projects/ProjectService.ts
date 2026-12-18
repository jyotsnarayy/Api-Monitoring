import type { ProjectRecord, KeyRecord, Input, UserRecord } from "../../shared/types.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import projectRepository from "./repository/ProjectRepository.js";
import apiKeyRepository from "./repository/ApiKeyRepository.js";
import keyCache from "../ingest/KeyCache.js";
import AppError from "../../shared/utils/AppError.js";

class ProjectService {
  projects: typeof projectRepository;
  apiKeys: typeof apiKeyRepository;
  cache: typeof keyCache;

  constructor(projects = projectRepository, apiKeys = apiKeyRepository, cache = keyCache) {
    this.projects = projects;
    this.apiKeys = apiKeys;
    this.cache = cache;
  }

  requireTenant(user: UserRecord) {
    if (!mongoose.isObjectIdOrHexString(user?.clientId)) throw new AppError("Organization scope is required", 403);
    return user.clientId!;
  }

  requireAdmin(user: UserRecord, manageKeys = false) {
    const clientId = this.requireTenant(user);
    if (user.role !== "client_admin" || (manageKeys && !user.permissions?.canCreateApiKeys)) {
      throw new AppError("Access denied", 403);
    }
    return clientId;
  }

  publicProject(project: ProjectRecord) {
    return {
      id: String(project._id), clientId: String(project.clientId), name: project.name,
      slug: project.slug, description: project.description, isActive: project.isActive,
      createdAt: project.createdAt,
    };
  }

  publicKey(key: KeyRecord) {
    return {
      keyId: key.keyId, projectId: String(key.projectId), name: key.name,
      keyPrefix: key.keyPrefix, environment: key.environment, isActive: key.isActive,
      expiresAt: key.expiresAt, createdAt: key.createdAt,
    };
  }

  async create(user: UserRecord, body: Input) {
    const clientId = this.requireAdmin(user);
    if (typeof body?.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 100 ||
        typeof body.slug !== "string" || !/^[a-z0-9-]{1,100}$/.test(body.slug.trim().toLowerCase()) ||
        (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 500))) {
      throw new AppError("Valid project name, slug and optional description are required", 400);
    }
    const project = await this.projects.create(clientId, user._id, {
      name: body.name.trim(), slug: body.slug.trim().toLowerCase(), description: body.description || "",
    });
    return this.publicProject(project);
  }

  async list(user: UserRecord, query: Input = {}) {
    const clientId = this.requireTenant(user);
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if ((query.page !== undefined && typeof query.page !== "string") ||
        (query.limit !== undefined && typeof query.limit !== "string") ||
        !Number.isSafeInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isSafeInteger((page - 1) * limit)) {
      throw new AppError("page must be positive and limit must be between 1 and 100", 400);
    }
    const { projects, total } = await this.projects.findAll(clientId, page, limit);
    return { projects: projects.map(project => this.publicProject(project)), page, limit, total };
  }

  async ownedProject(user: UserRecord, projectId: string) {
    const clientId = this.requireTenant(user);
    if (!mongoose.isObjectIdOrHexString(projectId)) throw new AppError("Invalid project ID", 400);
    const project = await this.projects.findById(clientId, projectId);
    if (!project) throw new AppError("Project not found", 404);
    return project;
  }

  async listApiKeys(user: UserRecord, projectId: string, query: Input = {}) {
    const clientId = this.requireAdmin(user, true);
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if ((query.page !== undefined && typeof query.page !== "string") ||
        (query.limit !== undefined && typeof query.limit !== "string") ||
        !Number.isSafeInteger(page) || page < 1 || page > 1000 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new AppError("Invalid key pagination", 400);
    }
    await this.ownedProject(user, projectId);
    const { keys, total } = await this.apiKeys.findAll(clientId, projectId, page, limit);
    return { keys: keys.map(key => this.publicKey(key)), total, page, limit };
  }

  async createApiKey(user: UserRecord, projectId: string, body: Input) {
    const clientId = this.requireAdmin(user, true);
    if (typeof body?.name !== "string" || !body.name.trim() || body.name.trim().length > 100 ||
        (body.environment !== undefined && (typeof body.environment !== "string" || !["production", "staging", "development", "testing"].includes(body.environment)))) {
      throw new AppError("Valid key name and environment are required", 400);
    }
    const expiresAt = body.expiresAt === undefined
      ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
      : typeof body.expiresAt === "string" ? new Date(body.expiresAt) : new Date(NaN);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      throw new AppError("expiresAt must be a future date", 400);
    }
    await this.ownedProject(user, projectId);
    const keyId = randomUUID();
    const apiKey = `am_${keyId}.${randomBytes(32).toString("hex")}`;
    const key = await this.apiKeys.create(clientId, projectId, user._id, {
      keyId, keyHash: createHash("sha256").update(apiKey).digest("hex"),
      keyPrefix: `am_${keyId}`, name: body.name.trim(),
      environment: (body.environment || "production") as KeyRecord["environment"], expiresAt,
    });
    return { apiKey, ...this.publicKey(key) };
  }

  async revokeApiKey(user: UserRecord, projectId: string, keyId: string) {
    const clientId = this.requireAdmin(user, true);
    if (typeof keyId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(keyId)) {
      throw new AppError("Invalid key ID", 400);
    }
    await this.ownedProject(user, projectId);
    const existing = await this.apiKeys.findById(clientId, projectId, keyId);
    if (!existing) throw new AppError("API key not found", 404);
    try {
      await this.cache.revoke(keyId, existing.expiresAt);
    } catch {
      throw new AppError("Key revocation unavailable", 503);
    }
    const key = await this.apiKeys.revoke(clientId, projectId, keyId);
    if (!key) throw new AppError("API key not found", 404);
    return this.publicKey(key);
  }
}

export { ProjectService };
export default new ProjectService();
