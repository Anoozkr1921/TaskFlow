import jwt, { type SignOptions } from "jsonwebtoken";
import { createHash } from "node:crypto";
import type { JwtPayload } from "jsonwebtoken";

import { env } from "../../config/env.js";

const JWT_ALGORITHM = "HS256" as const;

interface AccessTokenPayload {
    userId: string;
    role: string;
    tokenVersion: number;
}

interface RefreshTokenPayload {
    userId: string;
    familyId: string;
}

export const tokenService = {
    generateAccessToken(
        userId: string,
        role: string,
        tokenVersion: number
    ): string {
        const payload: AccessTokenPayload = {
            userId,
            role,
            tokenVersion,
        };

        return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
            algorithm: JWT_ALGORITHM,
            subject: userId,
            expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions["expiresIn"],
        });
    },

    generateRefreshToken(
        userId: string,
        familyId: string,
        tokenId: string
    ): string {
        const payload: RefreshTokenPayload = {
            userId,
            familyId,
        };

        return jwt.sign(payload, env.JWT_REFRESH_SECRET, {
            algorithm: JWT_ALGORITHM,
            subject: userId,
            jwtid: tokenId,
            expiresIn: env.JWT_REFRESH_EXPIRES_IN as SignOptions["expiresIn"],
        });
    },

    verifyAccessToken(token: string) {
        return jwt.verify(
            token,
            env.JWT_ACCESS_SECRET,
            { algorithms: [JWT_ALGORITHM] }
        );
    },

    verifyRefreshToken(token: string) {
        return jwt.verify(
            token,
            env.JWT_REFRESH_SECRET,
            { algorithms: [JWT_ALGORITHM] }
        );
    },

    hashRefreshToken(token: string): string {
        return createHash("sha256")
            .update(token)
            .digest("hex");
    },

    verifyAndDecodeRefreshToken(token: string) {
        const decoded = jwt.verify(
            token,
            env.JWT_REFRESH_SECRET,
            { algorithms: [JWT_ALGORITHM] }
        );

        if (typeof decoded === "string") {
            throw new Error("Invalid refresh token payload");
        }

        const payload = decoded as JwtPayload & {
            userId?: string;
            familyId?: string;
        };

        if (
            !payload.sub ||
            !payload.jti ||
            !payload.userId ||
            !payload.familyId ||
            typeof payload.sub !== "string" ||
            typeof payload.jti !== "string" ||
            typeof payload.userId !== "string" ||
            typeof payload.familyId !== "string" ||
            payload.sub !== payload.userId
        ) {
            throw new Error("Invalid refresh token payload");
        }

        return {
            userId: payload.userId,
            familyId: payload.familyId,
            tokenId: payload.jti,
        };
    },
};