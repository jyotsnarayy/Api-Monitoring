import type { AuthService } from "../../auth/AuthService.js";
import { Router } from "express";
import projectService from "../ProjectService.js";
import { authenticate, authorize } from "../../../shared/middleware/auth.js";
import ResponseFormatter from "../../../shared/utils/ResponseFormatter.js";

export function createProjectRouter(service = projectService, authService?: AuthService) {
  const router = Router();
  router.use(authenticate(authService), authorize("client_admin", "client_viewer"));

  router.post("/", authorize("client_admin"), async (req, res) => {
    const project = await service.create(req.user, req.body);
    res.status(201).json(ResponseFormatter.success(project, "Project created", 201));
  });

  router.get("/", async (req, res) => {
    const { projects, page, limit, total } = await service.list(req.user, req.query);
    res.json(ResponseFormatter.paginated(projects, page, limit, total));
  });

  router.get("/:id/api-keys", authorize("client_admin"), async (req, res) => {
    const { keys, total, page, limit } = await service.listApiKeys(req.user, String(req.params.id), req.query);
    res.json(ResponseFormatter.paginated(keys, page, limit, total));
  });

  router.post("/:id/api-keys", authorize("client_admin"), async (req, res) => {
    const key = await service.createApiKey(req.user, String(req.params.id), req.body);
    res.status(201).json(ResponseFormatter.success(key, "API key created. Save it; it is shown only once.", 201));
  });

  router.delete("/:id/api-keys/:keyId", authorize("client_admin"), async (req, res) => {
    const key = await service.revokeApiKey(req.user, String(req.params.id), String(req.params.keyId));
    res.json(ResponseFormatter.success(key, "API key revoked"));
  });

  return router;
}
