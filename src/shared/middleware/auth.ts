import type { RequestHandler, Request, Response, NextFunction } from "express";
import authService from "../../services/auth/AuthService.js";
import AppError from "../utils/AppError.js";

export function authenticate(service = authService): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { user, client } = await service.authenticate(req.headers.authorization);
      req.user = user;
      req.client = client;
      req.clientId = client ? String(client._id) : null;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function authorize(...roles: string[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return next(new AppError("Authentication required", 401));
    if (!roles.includes(req.user.role)) return next(new AppError("Access denied", 403));
    next();
  };
}
