
import type { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";

import { AppError } from "../utils/AppError.js";
import logger from "../config/logger.js";

export const errorHandler = (
    err: Error,
    _req: Request,
    res: Response,
    _next: NextFunction
) => {
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message,
        });
    }

    if (err instanceof ZodError) {
        return res.status(400).json({
            success: false,
            message: "Validation failed",
            errors: err.issues.map((issue) => ({
                field: issue.path.join("."),
                message: issue.message,
            })),
        });
    }

    logger.error({ err }, "Unhandled application error");

    return res.status(500).json({
        success: false,
        message: "Internal server error",
    });
};
