import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import authService from "../AuthService.js";
import { authenticate, authorize } from "../../../shared/middleware/auth.js";
import ResponseFormatter from "../../../shared/utils/ResponseFormatter.js";

export function createAuthRouter(service = authService) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json(ResponseFormatter.error("Too many authentication attempts", 429)),
  });

  router.post("/register", limiter, async (req, res) => {
    const result = await service.register(req.body);
    res.status(201).json(ResponseFormatter.success(result, "Organization and admin created", 201));
  });

  router.post("/login", limiter, async (req, res) => {
    const result = await service.login(req.body);
    res.json(ResponseFormatter.success(result, "Login successful"));
  });

  router.get("/me", authenticate(service), authorize("super_admin", "client_admin", "client_viewer"), (req, res) => {
    res.json(ResponseFormatter.success({
      user: service.publicUser(req.user),
      organization: service.publicClient(req.client),
    }));
  });

  return router;
}
