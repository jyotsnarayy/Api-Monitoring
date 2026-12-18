import type AppError from "../../../shared/utils/AppError.js";
import { metrics } from "../../../shared/observability/metrics.js";
import { Router, json } from "express";
import ingestService from "../IngestService.js";
import ResponseFormatter from "../../../shared/utils/ResponseFormatter.js";

export function createIngestRouter(service = ingestService) {
  const router = Router();
  router.post("/events", async (req, res, next) => {
    try {
      req.identity = await service.authenticate(req.headers["x-api-key"], { ip: req.ip, origin: req.headers.origin });
      await service.rateLimit(req.identity);
      next();
    } catch (caught) {
      const error = caught as AppError;
      metrics.ingest.inc({ result: error.statusCode === 429 ? "rate_limited" : "rejected" });
      if (error.retryAfter) res.set("Retry-After", String(error.retryAfter));
      next(error);
    }
  }, json({ limit: "64kb" }), async (req, res) => {
    const result = await service.ingest(req.identity, req.body);
    metrics.ingest.inc({ result: result.sampled ? "sampled" : "accepted" });
    res.status(202).json(ResponseFormatter.success(result,
      result.sampled ? "Event sampled out" : "Event accepted", 202));
  });
  return router;
}
