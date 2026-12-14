
import type { Request, Response, NextFunction } from "express";

import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";

const allowedOrigin = new URL(env.FRONTEND_URL).origin;

export const validateOrigin = (
    req: Request,
    _res: Response,
    next: NextFunction
) => {
    try {
        const origin = req.get("Origin");

        // Allow non-browser clients such as Postman.
        if (!origin) {
            next();
            return;
        }

        if (origin !== allowedOrigin) {
            throw new AppError("Origin not allowed", 403);
        }

        next();
    } catch (error) {
        next(error);
    }
};
