import type { ErrorRequestHandler } from "express";
import type { Failure } from "../types.js";
import logger from "../config/logger.js";
import ResponseFormatter from "../utils/ResponseFormatter.js";

const errorHandler: ErrorRequestHandler = (err: Failure, req, res, next) => {
  if (res.headersSent) return next(err);
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || "Internal Server Error";
  let errors: unknown = err.errors || null;
  if (err.type === "entity.parse.failed") {
    message = "Malformed JSON body";
    errors = null;
  }

  logger.error("Error occurred:", {
    message,
    statusCode,
    stack: statusCode >= 500 ? err.stack : undefined,
    path: req.path,
    method: req.method,
  });

  if (err.name === "ValidationError") {
    statusCode = 400;
    message = "Validation Error";
    errors = Object.values(err.errors || {}).map((e) => e.message);
  } else if (err.name === "MongoServerError" && err.code === 11000) {
    statusCode = 409;
    message = "Duplicate Key Error";
  } else if (err.name === "JsonWebTokenError") {
    statusCode = 401;
    message = "Invalid Token";
  } else if (err.name === "NotBeforeError" || err.name === "TokenExpiredError") {
    statusCode = 401;
    message = "Token Expired";
  }

  if (statusCode >= 500) {
    message = "Internal Server Error";
    errors = null;
  }

  res
    .status(statusCode)
    .json(ResponseFormatter.error(message, statusCode, errors));
};

export default errorHandler;
