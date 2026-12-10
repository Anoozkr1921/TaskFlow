import { randomUUID } from "node:crypto";

import { AppError } from "../../utils/AppError.js";
import { authRepository } from "./auth.repository.js";
import { env } from "../../config/env.js";
import { tokenService } from "./token.service.js";
import { refreshTokenRepository } from "./refresh-token.repository.js";


function getRefreshTokenExpiryDate(): Date {
    const duration = env.JWT_REFRESH_EXPIRES_IN;
    const days = Number.parseInt(duration, 10);

    if (!Number.isFinite(days) || days <= 0) {
        throw new Error(
            `Invalid JWT_REFRESH_EXPIRES_IN configuration: ${duration}`
        );
    }

    return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}


export const sessionService = {
    async createSession(userId: string, role: string) {
        const familyId = randomUUID();
        const tokenId = randomUUID();

        const refreshToken = tokenService.generateRefreshToken(
            userId,
            familyId,
            tokenId
        );

        const tokenHash = tokenService.hashRefreshToken(refreshToken);
        const expiresAt = getRefreshTokenExpiryDate();

        await refreshTokenRepository.create({
            id: tokenId,
            userId,
            familyId,
            tokenHash,
            expiresAt,
        });

        const accessToken = tokenService.generateAccessToken(userId, role);

        return {
            accessToken,
            refreshToken,
            expiresAt,
        };
    },

    async refresh(refreshToken: string) {
        let payload: ReturnType<
            typeof tokenService.verifyAndDecodeRefreshToken
        >;

        try {
            payload = tokenService.verifyAndDecodeRefreshToken(refreshToken);
        } catch {
            throw new AppError("Invalid or expired refresh token", 401);
        }

        const storedToken = await refreshTokenRepository.findById(
            payload.tokenId
        );

        if (!storedToken) {
            throw new AppError("Invalid refresh token", 401);
        }

        const incomingHash = tokenService.hashRefreshToken(refreshToken);

        if (
            storedToken.userId !== payload.userId ||
            storedToken.familyId !== payload.familyId ||
            storedToken.tokenHash !== incomingHash
        ) {
            throw new AppError("Invalid refresh token", 401);
        }

        if (storedToken.revokedAt) {
            if (storedToken.replacedByTokenId) {
                await refreshTokenRepository.revokeFamily(
                    storedToken.userId,
                    storedToken.familyId,
                    new Date()
                );
            }

            throw new AppError("Refresh token has already been used", 401);
        }

        if (storedToken.expiresAt <= new Date()) {
            throw new AppError("Refresh token has expired", 401);
        }

        const user = await authRepository.findUserById(payload.userId);

        if (!user) {
            throw new AppError("Invalid refresh token", 401);
        }

        const newTokenId = randomUUID();

        const newRefreshToken = tokenService.generateRefreshToken(
            user.id,
            storedToken.familyId,
            newTokenId
        );

        const now = new Date();

        const rotatedToken = await refreshTokenRepository.rotate({
            currentTokenId: storedToken.id,
            now,
            newToken: {
                id: newTokenId,
                userId: user.id,
                familyId: storedToken.familyId,
                tokenHash: tokenService.hashRefreshToken(newRefreshToken),
                expiresAt: getRefreshTokenExpiryDate(),
            },
        });

        if (!rotatedToken) {
            const latestToken = await refreshTokenRepository.findById(
                storedToken.id
            );

            if (latestToken?.replacedByTokenId) {
                await refreshTokenRepository.revokeFamily(
                    latestToken.userId,
                    latestToken.familyId,
                    new Date()
                );
            }

            throw new AppError("Refresh token is no longer valid", 401);
        }

        const newAccessToken = tokenService.generateAccessToken(
            user.id,
            user.role
        );

        return {
            accessToken: newAccessToken,
            refreshToken: newRefreshToken,
            expiresAt: rotatedToken.expiresAt,
        };
    },

    async logout(refreshToken: string) {
        let payload: ReturnType<
            typeof tokenService.verifyAndDecodeRefreshToken
        >;

        try {
            payload = tokenService.verifyAndDecodeRefreshToken(refreshToken);
        } catch {
            // Even an expired or invalid token should allow local logout.
            return;
        }

        const storedToken = await refreshTokenRepository.findById(
            payload.tokenId
        );

        if (!storedToken) {
            return;
        }

        const incomingHash = tokenService.hashRefreshToken(refreshToken);

        if (
            storedToken.userId !== payload.userId ||
            storedToken.familyId !== payload.familyId ||
            storedToken.tokenHash !== incomingHash
        ) {
            return;
        }

        await refreshTokenRepository.revokeFamily(
            storedToken.userId,
            storedToken.familyId,
            new Date()
        );
    },
    async logoutAll(userId: string) {
        await refreshTokenRepository.revokeAllForUser(
            userId,
            new Date()
        );
    },

};
