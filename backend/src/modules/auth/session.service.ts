import { randomUUID } from "node:crypto";

import { AppError } from "../../utils/AppError.js";
import { authRepository } from "./auth.repository.js";
import { env } from "../../config/env.js";
import { tokenService } from "./token.service.js";
import { refreshTokenRepository } from "./refresh-token.repository.js";
import { cryptoService } from "../../utils/crypto.js";

const RECOVERY_WINDOW_MS = 30 * 1000;

function getRefreshTokenExpiryDate(): Date {
    const duration = env.JWT_REFRESH_EXPIRES_IN;
    const match = /^([1-9]\d*)(s|m|h|d)$/.exec(duration);

    if (!match) {
        throw new Error(
            `Invalid JWT_REFRESH_EXPIRES_IN configuration: ${duration}`
        );
    }

    const amount = Number(match[1]);
    const unit = match[2];

    const millisecondsPerUnit: Record<string, number> = {
        s: 1000,
        m: 60 * 1000,
        h: 60 * 60 * 1000,
        d: 24 * 60 * 60 * 1000,
    };

    const milliseconds = amount * millisecondsPerUnit[unit];

    if (!Number.isSafeInteger(milliseconds)) {
        throw new Error("Refresh-token duration is too large");
    }

    return new Date(Date.now() + milliseconds);
}

type StoredRefreshToken = NonNullable<
    Awaited<ReturnType<typeof refreshTokenRepository.findById>>
>;

async function getActiveUser(
    userId: string,
    familyId: string
) {
    const user = await authRepository.findUserById(userId);

    if (!user) {
        throw new AppError("Invalid refresh token", 401);
    }

    if (user.status !== "ACTIVE") {
        // Do not allow this session family to become usable again
        // through replacement-token recovery.
        await refreshTokenRepository.revokeFamily(
            userId,
            familyId,
            new Date()
        );

        throw new AppError("Your account is not active", 403);
    }

    return user;
}

async function recoverReplacementToken(
    storedToken: StoredRefreshToken
): Promise<{ refreshToken: string; expiresAt: Date } | null> {
    const recoveryDeadline = storedToken.replacementTokenExpiresAt;

    if (
        !storedToken.replacedByTokenId ||
        !storedToken.replacementTokenEncrypted ||
        !recoveryDeadline ||
        recoveryDeadline <= new Date()
    ) {
        return null;
    }

    try {
        const replacementToken = cryptoService.decrypt(
            storedToken.replacementTokenEncrypted
        );

        const replacementPayload =
            tokenService.verifyAndDecodeRefreshToken(replacementToken);

        const replacementRecord =
            await refreshTokenRepository.findById(
                storedToken.replacedByTokenId
            );

        if (
            replacementPayload.tokenId !== storedToken.replacedByTokenId ||
            replacementPayload.userId !== storedToken.userId ||
            replacementPayload.familyId !== storedToken.familyId ||
            !replacementRecord ||
            replacementRecord.revokedAt ||
            replacementRecord.expiresAt <= new Date() ||
            replacementRecord.userId !== storedToken.userId ||
            replacementRecord.familyId !== storedToken.familyId ||
            replacementRecord.tokenHash !==
            tokenService.hashRefreshToken(replacementToken)
        ) {
            return null;
        }

        return {
            refreshToken: replacementToken,
            expiresAt: replacementRecord.expiresAt,
        };
    } catch {
        // Invalid, expired, or corrupted recovery data fails closed.
        return null;
    }
}

export const sessionService = {
    async createSession(
        userId: string,
        _role: string,
        _tokenVersion: number
    ) {
        const familyId = randomUUID();
        const tokenId = randomUUID();

        const refreshToken = tokenService.generateRefreshToken(
            userId,
            familyId,
            tokenId
        );

        const tokenHash = tokenService.hashRefreshToken(refreshToken);
        const expiresAt = getRefreshTokenExpiryDate();

        const user = await refreshTokenRepository.createSession({
            id: tokenId,
            userId,
            familyId,
            tokenHash,
            expiresAt,
        });

        if (!user) {
            throw new AppError("Your account is not active", 403);
        }

        const accessToken = tokenService.generateAccessToken(
            user.id,
            user.role,
            user.tokenVersion
        );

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

        if (
            !storedToken.revokedAt &&
            storedToken.expiresAt <= new Date()
        ) {
            throw new AppError("Refresh token has expired", 401);
        }

        // Validate account status before normal refresh or recovery.
        const user = await getActiveUser(
            storedToken.userId,
            storedToken.familyId
        );

        // Handle an already-used refresh token.
        if (storedToken.revokedAt) {
            const recovered = await recoverReplacementToken(storedToken);

            if (recovered) {
                return {
                    accessToken: tokenService.generateAccessToken(
                        user.id,
                        user.role,
                        user.tokenVersion
                    ),
                    refreshToken: recovered.refreshToken,
                    expiresAt: recovered.expiresAt,
                };
            }

            // Reuse outside the recovery window is treated as suspicious.
            if (storedToken.replacedByTokenId) {
                await refreshTokenRepository.revokeFamily(
                    storedToken.userId,
                    storedToken.familyId,
                    new Date()
                );
            }

            throw new AppError("Refresh token has already been used", 401);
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
            replacementTokenEncrypted:
                cryptoService.encrypt(newRefreshToken),
            replacementTokenExpiresAt: new Date(
                now.getTime() + RECOVERY_WINDOW_MS
            ),
        });

        if (!rotatedToken) {
            // Rotation may have failed because another request won,
            // logout revoked the family, or the account became inactive.
            const latestUser = await getActiveUser(
                user.id,
                storedToken.familyId
            );

            // Another request may have completed the rotation.
            // Recover the same replacement token instead of creating another.
            const latestToken = await refreshTokenRepository.findById(
                storedToken.id
            );

            if (latestToken?.revokedAt) {
                const recovered = await recoverReplacementToken(latestToken);

                if (recovered) {
                    return {
                        accessToken: tokenService.generateAccessToken(
                            latestUser.id,
                            latestUser.role,
                            latestUser.tokenVersion
                        ),
                        refreshToken: recovered.refreshToken,
                        expiresAt: recovered.expiresAt,
                    };
                }

                // Recovery failed. Revoke the family if this token was replaced.
                if (latestToken.replacedByTokenId) {
                    await refreshTokenRepository.revokeFamily(
                        latestToken.userId,
                        latestToken.familyId,
                        new Date()
                    );
                }
            }

            throw new AppError("Refresh token is no longer valid", 401);
        }

        const newAccessToken = tokenService.generateAccessToken(
            user.id,
            user.role,
            user.tokenVersion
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