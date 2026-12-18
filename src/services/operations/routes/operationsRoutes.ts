import type { AuthService } from "../../auth/AuthService.js";
import { Router } from "express";
import alertService from "../AlertService.js";
import deadLetterService from "../DeadLetterService.js";
import { authenticate, authorize } from "../../../shared/middleware/auth.js";
import ResponseFormatter from "../../../shared/utils/ResponseFormatter.js";

export function createOperationsRouter(alerts = alertService, dlq = deadLetterService, authService?: AuthService) {
  const router = Router();
  router.use(authenticate(authService), authorize("client_admin", "client_viewer"));
  router.post("/:id/alerts", authorize("client_admin"), async (req, res) => res.status(201).json(ResponseFormatter.success(await alerts.create(req.user, String(req.params.id), req.body), "Alert rule created", 201)));
  router.get("/:id/alerts", async (req, res) => {
    const { items, total, page, limit } = await alerts.list(req.user, String(req.params.id), req.query);
    res.json(ResponseFormatter.paginated(items, page, limit, total));
  });
  router.patch("/:id/alerts/:ruleId", authorize("client_admin"), async (req, res) => res.json(ResponseFormatter.success(await alerts.enabled(req.user, String(req.params.id), String(req.params.ruleId), req.body), "Alert rule updated")));
  router.get("/:id/incidents", async (req, res) => {
    const { items, total, page, limit } = await alerts.list(req.user, String(req.params.id), req.query, true);
    res.json(ResponseFormatter.paginated(items, page, limit, total));
  });
  router.get("/:id/dead-letters", authorize("client_admin"), async (req, res) => {
    const { items, total, page, limit } = await dlq.list(req.user, String(req.params.id), req.query);
    res.json(ResponseFormatter.paginated(items, page, limit, total));
  });
  router.get("/:id/dead-letters/:failureId", authorize("client_admin"), async (req, res) => res.json(ResponseFormatter.success(await dlq.detail(req.user, String(req.params.id), String(req.params.failureId)))));
  router.post("/:id/dead-letters/:failureId/replay", authorize("client_admin"), async (req, res) => res.status(202).json(ResponseFormatter.success(await dlq.replay(req.user, String(req.params.id), String(req.params.failureId)), "Replay confirmed by broker", 202)));
  router.post("/:id/dead-letters/:failureId/discard", authorize("client_admin"), async (req, res) => res.json(ResponseFormatter.success(await dlq.discard(req.user, String(req.params.id), String(req.params.failureId)), "Dead letter discarded; recoverable for 30 days")));
  return router;
}
