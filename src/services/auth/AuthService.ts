import type { ClientRecord, Input, UserRecord } from "../../shared/types.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import config from "../../shared/config/env.js";
import AppError from "../../shared/utils/AppError.js";
import SecurityUtils from "../../shared/utils/SecurityUtils.js";
import userRepository from "./routes/userRepository.js";

class AuthService {
  repository: typeof userRepository;
  jwtConfig: typeof config.jwt;

  constructor(repository = userRepository, jwtConfig = config.jwt) {
    this.repository = repository;
    this.jwtConfig = jwtConfig;
  }

  requireSecret() {
    if (!this.jwtConfig.secret) throw new AppError("Authentication is not configured", 503);
  }

  publicUser(user: UserRecord) {
    return {
      id: String(user._id),
      username: user.username,
      email: user.email,
      role: user.role,
      clientId: user.clientId ? String(user.clientId) : null,
      permissions: user.permissions,
    };
  }

  publicClient(client: ClientRecord | null) {
    return client ? { id: String(client._id), name: client.name, slug: client.slug } : null;
  }

  token(user: UserRecord) {
    this.requireSecret();
    return jwt.sign({}, this.jwtConfig.secret!, {
      algorithm: "HS256",
      subject: String(user._id),
      expiresIn: this.jwtConfig.expiresIn as jwt.SignOptions["expiresIn"],
      issuer: "api-monitoring",
      audience: "api-monitoring-dashboard",
    });
  }

  async register(body: Input) {
    this.requireSecret();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("Registration details are required", 400);
    }
    const fields = ["username", "email", "password", "organizationName", "organizationSlug"];
    if (fields.some(field => typeof body[field] !== "string" || !body[field].trim())) {
      throw new AppError(`Required fields: ${fields.join(", ")}`, 400);
    }
    const data = {
      username: (body.username as string).trim(),
      email: (body.email as string).trim().toLowerCase(),
      password: body.password as string,
      organizationName: (body.organizationName as string).trim(),
      organizationSlug: (body.organizationSlug as string).trim().toLowerCase(),
    };
    if (!/^[a-zA-Z0-9_.-]{3,100}$/.test(data.username) ||
        data.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ||
        data.organizationName.length < 2 || data.organizationName.length > 100 ||
        !/^[a-z0-9-]{1,100}$/.test(data.organizationSlug)) {
      throw new AppError("Invalid username, email, organization name or slug", 400);
    }
    const validation = SecurityUtils.validatePassword(data.password);
    if (!validation.success) throw new AppError("Invalid password", 400, validation.errors);
    const { user, client } = await this.repository.createOrganizationAdmin(data);
    return { token: this.token(user), user: this.publicUser(user), organization: this.publicClient(client) };
  }

  async login(body: Input) {
    this.requireSecret();
    if (typeof body?.email !== "string" || typeof body?.password !== "string" ||
        !body.email.trim() || !body.password || Buffer.byteLength(body.password, "utf8") > 72) {
      throw new AppError("Email and password are required", 400);
    }
    const user = await this.repository.findByEmail(body.email.trim().toLowerCase());
    if (!user || !user.isActive || !await bcrypt.compare(body.password, user.password)) {
      throw new AppError("Invalid email or password", 401);
    }
    const client = await this.activeClient(user);
    return { token: this.token(user), user: this.publicUser(user), organization: this.publicClient(client) };
  }

  async activeClient(user: UserRecord) {
    if (user.role === "super_admin") return null;
    if (!user.clientId) throw new AppError("Organization unavailable", 403);
    const client = await this.repository.findClient(user.clientId);
    if (!client || !client.isActive) throw new AppError("Organization unavailable", 403);
    return client;
  }

  async authenticate(authorization: string | undefined) {
    this.requireSecret();
    const match = typeof authorization === "string" && /^Bearer (\S+)$/i.exec(authorization);
    if (!match) throw new AppError("Bearer token is required", 401);
    const payload = jwt.verify(match[1], this.jwtConfig.secret!, {
      algorithms: ["HS256"], issuer: "api-monitoring", audience: "api-monitoring-dashboard",
    });
    if (typeof payload === "string" || !mongoose.isObjectIdOrHexString(payload.sub!) || !Number.isFinite(payload.exp)) {
      throw new AppError("Invalid token", 401);
    }
    const user = await this.repository.findById(payload.sub!);
    if (!user || !user.isActive) throw new AppError("User unavailable", 401);
    const client = await this.activeClient(user);
    return { user, client };
  }
}

export { AuthService };
export default new AuthService();
