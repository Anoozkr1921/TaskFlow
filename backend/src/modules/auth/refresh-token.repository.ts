
import { prisma } from "../../config/database.js";

interface CreateRefreshTokenInput {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
}

interface RotateRefreshTokenInput {
    currentTokenId: string;
    newToken: CreateRefreshTokenInput;
    now: Date;
}

export const refreshTokenRepository = {
    // Create a new refresh-token record.
    async create(data: CreateRefreshTokenInput) {
        return prisma.refreshToken.create({
            data,
        });
    },

    // Find a refresh token using its unique ID.
    async findById(tokenId: string) {
        return prisma.refreshToken.findUnique({
            where: { id: tokenId },
        });
    },

    // Atomically revoke the old token and create its replacement.
    async rotate(data: RotateRefreshTokenInput) {
        return prisma.$transaction(async (tx) => {
            // 1. Create the replacement token first.
            const newToken = await tx.refreshToken.create({
                data: data.newToken,
            });

            // 2. Revoke the old token and link it to the replacement.
            const revoked = await tx.refreshToken.updateMany({
                where: {
                    id: data.currentTokenId,
                    revokedAt: null,
                    expiresAt: {
                        gt: data.now,
                    },
                },
                data: {
                    revokedAt: data.now,
                    replacedByTokenId: newToken.id,
                },
            });

            // 3. If the old token could not be revoked,
            // remove the newly created token.
            if (revoked.count !== 1) {
                await tx.refreshToken.delete({
                    where: {
                        id: newToken.id,
                    },
                });

                return null;
            }

            return newToken;
        });
    },

    // Revoke one active token.
    async revokeToken(tokenId: string, now: Date) {
        return prisma.refreshToken.updateMany({
            where: {
                id: tokenId,
                revokedAt: null,
            },
            data: {
                revokedAt: now,
            },
        });
    },

    // Revoke every active token belonging to a login session.
    async revokeFamily(
        userId: string,
        familyId: string,
        now: Date
    ) {
        return prisma.refreshToken.updateMany({
            where: {
                userId,
                familyId,
                revokedAt: null,
            },
            data: {
                revokedAt: now,
            },
        });
    },
    async revokeAllForUser(userId: string, now: Date) {
        return prisma.refreshToken.updateMany({
            where: {
                userId,
                revokedAt: null,
            },
            data: {
                revokedAt: now,
            },
        });
    },
};
