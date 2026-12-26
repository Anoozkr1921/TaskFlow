
import type { Request, Response, NextFunction } from "express";
import type { JwtPayload } from "jsonwebtoken";

import { tokenService } from "../modules/auth/token.service.js";
import { authRepository } from "../modules/auth/auth.repository.js";
import { AppError } from "../utils/AppError.js";

export const authenticate = async (
    req: Request,
    _res: Response,
    next: NextFunction
) => {
    try {
        const authorization = req.headers.authorization;

        if (!authorization?.startsWith("Bearer ")) {
            throw new AppError("Authentication required", 401);
        }

        const accessToken = authorization.slice(7);

        let decoded: string | JwtPayload;

        // Verify JWT separately so database errors aren't mistaken
        // for invalid tokens.
        try {
            decoded = tokenService.verifyAccessToken(accessToken);
        } catch {
            throw new AppError("Invalid or expired access token", 401);
        }

        if (typeof decoded === "string") {
            throw new AppError("Invalid access token", 401);
        }

        const payload = decoded as JwtPayload & {
            userId?: string;
            tokenVersion?: number;
        };

        if (
            !payload.sub ||
            !payload.userId ||
            payload.sub !== payload.userId ||
            typeof payload.tokenVersion !== "number" ||
            !Number.isInteger(payload.tokenVersion) ||
            payload.tokenVersion < 0
        ) {
            throw new AppError("Invalid access token", 401);
        }

        // Fetch the latest user and workspace information from PostgreSQL.
        const user = await authRepository.findUserById(payload.userId);

        if (!user) {
            throw new AppError("User not found", 401);
        }

        if (payload.tokenVersion !== user.tokenVersion) {
            throw new AppError("Access token has been revoked", 401);
        }

        if (user.status !== "ACTIVE") {
            throw new AppError("Your account is not active", 403);
        }

        // A valid account must have an associated personal workspace.
        if (!user.workspace) {
            throw new AppError("User workspace is unavailable", 403);
        }

        // Always use current database values, never JWT-supplied values.
        req.user = {
            userId: user.id,
            role: user.role,
            workspaceId: user.workspace.id,
        };

        next();
    } catch (error) {
        next(error);
    }
};
