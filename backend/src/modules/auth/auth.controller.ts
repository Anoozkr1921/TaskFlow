
import type { Request, Response, NextFunction } from "express";

import { authService } from "./auth.service.js";
import { sessionService } from "./session.service.js";
import { registerSchema, loginSchema } from "./auth.validator.js";

const REFRESH_COOKIE_NAME = "taskflow_refresh_token";

const refreshCookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: "/api/v1/auth",
};

export const authController = {
    async register(req: Request, res: Response, next: NextFunction) {
        try {
            const data = registerSchema.parse(req.body);

            const user = await authService.register(data);

            res.status(201).json({
                success: true,
                message: "Account created successfully",
                data: { user },
            });
        } catch (error) {
            next(error);
        }
    },

    async login(req: Request, res: Response, next: NextFunction) {
        try {
            const data = loginSchema.parse(req.body);

            const result = await authService.login(data);

            res.cookie(
                REFRESH_COOKIE_NAME,
                result.tokens.refreshToken,
                {
                    ...refreshCookieOptions,
                    expires: result.tokens.expiresAt,
                }
            );

            res.status(200).json({
                success: true,
                message: "Login successful",
                data: {
                    user: result.user,
                    accessToken: result.tokens.accessToken,
                },
            });
        } catch (error) {
            next(error);
        }
    },

    async refresh(req: Request, res: Response, next: NextFunction) {
        try {
            const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];

            if (typeof refreshToken !== "string" || !refreshToken) {
                res.status(401).json({
                    success: false,
                    message: "Refresh token is required",
                });
                return;
            }

            const tokens = await sessionService.refresh(refreshToken);

            res.cookie(
                REFRESH_COOKIE_NAME,
                tokens.refreshToken,
                {
                    ...refreshCookieOptions,
                    expires: tokens.expiresAt,
                }
            );

            res.status(200).json({
                success: true,
                message: "Token refreshed successfully",
                data: {
                    accessToken: tokens.accessToken,
                },
            });
        } catch (error) {
            next(error);
        }
    },

    async logout(req: Request, res: Response, next: NextFunction) {
        try {
            const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];

            if (typeof refreshToken === "string" && refreshToken) {
                await sessionService.logout(refreshToken);
            }

            res.clearCookie(
                REFRESH_COOKIE_NAME,
                refreshCookieOptions
            );

            res.status(200).json({
                success: true,
                message: "Logged out successfully",
            });
        } catch (error) {
            next(error);
        }
    },

    async logoutAll(req: Request, res: Response, next: NextFunction) {
        try {
            if (!req.user) {
                throw new Error("Authenticated user not found");
            }

            await sessionService.logoutAll(req.user.userId);

            res.clearCookie(
                REFRESH_COOKIE_NAME,
                refreshCookieOptions
            );

            res.status(200).json({
                success: true,
                message: "Logged out from all devices successfully",
            });
        } catch (error) {
            next(error);
        }
    },


};
