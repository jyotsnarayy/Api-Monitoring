import ApiKey from "../../../shared/models/ApiKey.js";
import Client from "../../../shared/models/Client.js";
import Project from "../../../shared/models/Project.js";

class IngestRepository {
  async resolveKey(keyId: string, keyHash: string) {
    // The secret hash establishes tenant scope; callers cannot supply it separately.
    const key = await ApiKey.findOne({
      keyId, keyHash, isActive: true, "permissions.canIngest": true, expiresAt: { $gt: new Date() },
    }).maxTimeMS(5000).lean();
    if (!key) return null;
    const [client, project] = await Promise.all([
      Client.exists({ _id: key.clientId, isActive: true }).maxTimeMS(5000),
      Project.exists({ _id: key.projectId, clientId: key.clientId, isActive: true }).maxTimeMS(5000),
    ]);
    if (!client || !project) return null;
    return {
      keyId, keyHash, apiKeyId: String(key._id), tenantId: String(key.clientId), projectId: String(key.projectId),
      environment: key.environment, expiresAt: key.expiresAt.toISOString(),
      allowedServices: key.permissions!.allowedServices || [],
      allowedIPs: key.security?.allowedIPs || [], allowedOrigins: key.security?.allowedOrigins || [],
    };
  }
}

export default new IngestRepository();
