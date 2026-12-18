import type { AuthService } from "../../auth/AuthService.js";
import { Router } from "express";
import service from "../AnalyticsService.js";
import { authenticate, authorize } from "../../../shared/middleware/auth.js";
import ResponseFormatter from "../../../shared/utils/ResponseFormatter.js";

export function createAnalyticsRouter(analytics = service, authService?: AuthService) {
  const router = Router();
  router.use(authenticate(authService), authorize("client_admin", "client_viewer"));
  for (const kind of ["overview", "metrics", "endpoints"] as const) {
    router.get(`/${kind}`, async (req, res) => {
      res.json(ResponseFormatter.success(await analytics.aggregate(req.user, req.query, kind)));
    });
  }
  router.get("/errors", async (req, res) => res.json(ResponseFormatter.success(await analytics.errors(req.user, req.query))));
  router.get("/events", async (req, res) => {
    const { events, total, page, limit } = await analytics.events(req.user, req.query);
    res.json(ResponseFormatter.paginated(events, page, limit, total));
  });
  router.get("/events/:eventId", async (req, res) => {
    res.json(ResponseFormatter.success(await analytics.event(req.user, req.query, String(req.params.eventId))));
  });
  return router;
}
